# experiments/views.py
import os
import shlex
from kombu.exceptions import OperationalError

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Q
from django.http import FileResponse, JsonResponse
from django.contrib.auth.models import User

from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated

from datasets.models import CSVDataset
from scripts.algorithms import validate_algorithm_arguments
from scripts.models import Script
from .models import SparkExperiment, PUBLIC
from .parameter_values import ParameterValuesError, iter_experiments, plan_experiments
from .tasks import run_db_script


# def _get_result_path(experiment):
#     shared_dir = os.environ.get('SPARK_SHARED_DIR', '/opt/spark/apps')
#     return os.path.join(shared_dir, f'{experiment.id}_results.txt')

# Author: Chris Jones
# Date: August 31 2026
# Purpose: Helper method for checking if experiment result exists
def _has_experiment_result(experiment):
    return bool(
        experiment.result
        and experiment.result.name
        and experiment.result.storage.exists(experiment.result.name)
    )

# Author: Chris Jones
# Date: August 31st, 2026
# Purpose: Helper method for getting experiment data so that it can be properly rendered on the page.
# Previously, exp.output was used but was causing an HTTP 500 error. Using this method prevents that.
def _read_experiment_output(experiment):
    if not experiment.output:
        return ''

    try: 
        with experiment.output.open('rb') as output_file:
            return output_file.read().decode('utf-8', errors='replace')
    except (FileNotFoundError, OSError):
        return ''

def _serialize_experiment_summary(experiment):
    has_result = _has_experiment_result(experiment) # use helper method for checking if the experiment result exists
    return {
        "id": experiment.id,
        "script_id": experiment.script_id,
        "dataset_id": experiment.dataset_id,
        "script_name": experiment.script.name,
        "dataset_name": experiment.dataset.name if experiment.dataset else '',
        "args": experiment.args,
        "param_values": experiment.param_values,
        "status": experiment.status,
        "created_at": experiment.created_at,
        "has_result": has_result,
        "result_url": f"/experiments/{experiment.id}/result/" if has_result else '', # update to use new has_result bool
    }

def _find_active_duplicate(*, user_id, script_id, dataset_id, args):
    argument_values = shlex.split(args)

    candidates = SparkExperiment.objects.filter(
        user_id=user_id,
        script_id=script_id,
        dataset_id=dataset_id,
        status__in=('Queued', 'Running'),
    ).only('id', 'args')

    for candidate in candidates:
        try:
            candidate_values = shlex.split(candidate.args)
        except ValueError:
            # an older record with malformed quotes cannot be compared.
            continue

        if candidate_values == argument_values:
            return candidate
    
    return None


### ENDPOINT FUNCTIONS ###

# 1. GET: List all experiments for the logged-in user
@api_view(['GET'])
@permission_classes([IsAuthenticated])
def list_experiments(request):
    # Fetch experiments belonging to the user, newest first
    experiments = SparkExperiment.objects.select_related('script', 'dataset').filter(user=request.user).order_by('-created_at')

    # Format the data for the frontend
    experiment_data = [_serialize_experiment_summary(exp) for exp in experiments]

    return JsonResponse(experiment_data, safe=False)

# 2. GET: Allows for the frontend to watch an experiments results
@api_view(['GET'])
@permission_classes([IsAuthenticated])
def get_experiment_detail(request, experiment_id):
    try:
        exp = SparkExperiment.objects.select_related('script', 'dataset').get(
            id=experiment_id,
            user=request.user,
        )
        has_result = _has_experiment_result(exp) # update to use helper method
        return JsonResponse({
            "id": exp.id,
            "script_id": exp.script_id,
            "dataset_id": exp.dataset_id,
            "script_name": exp.script.name,
            "dataset_name": exp.dataset.name if exp.dataset else '',
            "args": exp.args,
            "param_values": exp.param_values,
            "status": exp.status,
            "output": _read_experiment_output(exp),
            "created_at": exp.created_at,
            "has_result": has_result,
            "result_url": f"/experiments/{exp.id}/result/" if has_result else '',
        })
    except SparkExperiment.DoesNotExist:
        return JsonResponse({"error": "Not found"}, status=404)

# 3. POST: Construct new experiments without immediately running them.
# Send either `args` (one experiment) or `parameters`, which maps the
# algorithm's parameter names to a value, a list of values, or a
# {start, stop, step} range. With `parameters`, one experiment is created for
# every combination of the chosen values.
@api_view(['POST'])
@permission_classes([IsAuthenticated])
def create_experiment(request):
    script_id = request.data.get('script_id')
    dataset_id = request.data.get('dataset_id')
    args = request.data.get('args', '')
    parameters = request.data.get('parameters')

    if not script_id or not dataset_id:
        return JsonResponse({"error": "Both script_id and dataset_id are required"}, status=400)

    # Check permissions: the script and dataset must be mine OR public.
    # ValidationError: the id is not a UUID.
    try:
        script = Script.objects.get(
            Q(id=script_id) & (Q(user=request.user) | Q(access_level=PUBLIC))
        )
    except (Script.DoesNotExist, ValidationError, ValueError, TypeError):
        return JsonResponse({"error": "Script not found or access denied"}, status=404)
    try:
        dataset = CSVDataset.objects.get(
            Q(id=dataset_id) & (Q(user=request.user) | Q(access_level=PUBLIC))
        )
    except (CSVDataset.DoesNotExist, ValidationError, ValueError, TypeError):
        return JsonResponse({"error": "Dataset not found or access denied"}, status=404)

    if parameters is None:
        args, argument_error = validate_algorithm_arguments(script, args)
        if argument_error:
            return JsonResponse({"error": argument_error}, status=400)
        combinations = [(None, args)]
    else:
        try:
            plan = plan_experiments(script.algorithm_config, parameters, settings.MAX_EXPERIMENTS_PER_REQUEST)
            combinations = list(iter_experiments(script.algorithm_config, plan))
        except ParameterValuesError as error:
            return JsonResponse({"error": str(error), "errors": error.errors}, status=400)

    with transaction.atomic():
        experiments = [
            SparkExperiment.objects.create(
                user=request.user,
                script=script,
                dataset=dataset,
                args=combination_args,
                param_values=param_values,
                status='Pending',
            )
            for param_values, combination_args in combinations
        ]

    return JsonResponse({
        "message": (
            "Experiment created successfully" if len(experiments) == 1
            else f"{len(experiments)} experiments created successfully"
        ),
        "experiment_id": experiments[0].id,
        "experiment_ids": [experiment.id for experiment in experiments],
        "status": 'Pending',
    }, status=201)

# 4. POST: Trigger the Spark run for an existing ID
@api_view(['POST'])
@permission_classes([IsAuthenticated])
def run_script(request, script_id):
    # Get dataset_id from POST data
    dataset_id = request.data.get('dataset_id')
    args = request.data.get('args', '')

    if not dataset_id:
        return JsonResponse({"error": "dataset_id is required"}, status=400)

    try:
        # Check permissions: script must be mine OR public
        script = Script.objects.get(
            Q(id=script_id) & (Q(user=request.user) | Q(access_level=PUBLIC))
        )

        args, argument_error = validate_algorithm_arguments(script, args)
        if argument_error:
            return JsonResponse({"error": argument_error}, status=400)

        # Validate Dataset permissions (Mine OR Public)
        dataset = CSVDataset.objects.get(
            Q(id=dataset_id) & (Q(user=request.user) | Q(access_level=PUBLIC))
        )

        # experiment = SparkExperiment.objects.create(
        #     user=request.user,
        #     script=script,
        #     dataset=dataset,
        #     args=args,
        #     status='Queued'
        # )
        
        with transaction.atomic():
            User.objects.select_for_update().get(pk=request.user.pk)

            duplicate = _find_active_duplicate(
                user_id=request.user.pk,
                script_id=script.pk,
                dataset_id=dataset.pk,
                args=args,
            )

            if duplicate is not None:
                return JsonResponse(
                    {
                        "error": (
                            "An experiment with these settings is "
                            "already queued or running."
                        ),
                        "experiment_id": duplicate.id,
                    },
                    status=409,
                )
            
            experiment = SparkExperiment.objects.create(
                user=request.user,
                script=script,
                dataset=dataset,
                args=args,
                status="Queued",
            )

        # Commit the new record before the worker can receive its ID.
        try:
            run_db_script.delay(experiment.id)
        except OperationalError:
            SparkExperiment.objects.filter(
                pk=experiment.pk,
                status='Queued',
            ).update(status='Failed')

            return JsonResponse(
                {
                    "error": (
                        "Experiment execution service is unavailable. "
                        "Please try again shortly."
                    ),
                },
                status=503,
            )

        return JsonResponse(
            {"experiment_id": experiment.id, "status": "Queued"},
        )
    except Script.DoesNotExist:
        return JsonResponse({"error": "Script not found or access denied"}, status=404)
    except CSVDataset.DoesNotExist:
        return JsonResponse({"error": "Dataset not found or access denied"}, status=404)
    except ValueError:
        return JsonResponse({"error": "Experiment arguments contain an unmatched quote."}, status=400)

# 5. POST: Queue an already existing Experiment
@api_view(['POST'])
@permission_classes([IsAuthenticated])
def run_experiment(request, experiment_id):  # <-- New Method
    try:
        # Commit the Queued state before publishing the task. The worker only
        # claims Queued rows, so it must never see the pre-commit status.
        with transaction.atomic():

            # acquiring the user lock before the experiment lock:
            # serialize queue submission for this user
            User.objects.select_for_update().get(pk=request.user.pk)

            experiment = SparkExperiment.objects.select_for_update().get(
                id=experiment_id,
                user=request.user,
            )

            if experiment.status in ('Queued', 'Running'):
                return JsonResponse(
                    {"error": "This experiment is already queued or running."},
                    status=409,
                )

            # Saved experiments may predate the manifest migration. Check them
            # before queueing as well, and store the same canonical arguments
            # used when comparing newly submitted experiments for duplicates.
            args, argument_error = validate_algorithm_arguments(experiment.script, experiment.args)
            if argument_error:
                return JsonResponse({'error': argument_error}, status=400)
            experiment.args = args

            # use helper method to identify any active duplicates
            duplicate = _find_active_duplicate(
                user_id=request.user.pk,
                script_id=experiment.script_id,
                dataset_id=experiment.dataset_id,
                args=experiment.args,
            )

            if duplicate is not None:
                return JsonResponse(
                    {
                        "error": (
                            "An experiment with these settings is "
                            "already queued or running."
                        ),
                        "experiment_id": duplicate.id,
                    },
                    status=409,
                )

            # else, the experiment is not already queued or running
            previous_status = experiment.status
            experiment.status = 'Queued'
            experiment.save(update_fields=['status', 'args'])

        # The worker replaces stale output/result artifacts once it has
        # actually accepted the job. Until then, preserve the previous run.
        try:
            run_db_script.delay(experiment.id)
        except OperationalError:
            # Never leave a Queued row without a task.
            SparkExperiment.objects.filter(pk=experiment.pk, status='Queued').update(status=previous_status)
            raise

        return JsonResponse(
            {"experiment_id": experiment.id, "status": "Queued", "message": "Experiment added to queue"})
    except SparkExperiment.DoesNotExist:
        return JsonResponse({"error": "Experiment not found or access denied"}, status=404)
    except OperationalError:
        return JsonResponse(
            {"error": "Experiment execution service is unavailable. Please try again shortly."},
            status=503,
        )
    except ValueError:
        return JsonResponse(
            {"error": "Experiment arguments contain an unmatched quote."},
            status=400,
        )


# POST: Queue every Pending experiment of the current user, oldest first.
# Each one gets the same checks as run_experiment; an experiment that fails a
# check stays Pending and is reported in `skipped` with the reason.
@api_view(['POST'])
@permission_classes([IsAuthenticated])
def run_pending_experiments(request):
    queued, skipped = [], []
    with transaction.atomic():
        # Same lock order as run_experiment: the user, then the experiments.
        User.objects.select_for_update().get(pk=request.user.pk)
        pending = list(
            SparkExperiment.objects.select_for_update().select_related('script')
            .filter(user=request.user, status='Pending').order_by('created_at')
        )
        for experiment in pending:
            args, argument_error = validate_algorithm_arguments(experiment.script, experiment.args)
            if argument_error:
                skipped.append({"experiment_id": experiment.id, "reason": argument_error})
                continue
            try:
                # Rows queued earlier in this loop count as active, so two
                # identical pending experiments are not both queued.
                duplicate = _find_active_duplicate(
                    user_id=request.user.pk,
                    script_id=experiment.script_id,
                    dataset_id=experiment.dataset_id,
                    args=args,
                )
            except ValueError:
                skipped.append({"experiment_id": experiment.id, "reason": "Arguments contain an unmatched quote."})
                continue
            if duplicate is not None:
                skipped.append({
                    "experiment_id": experiment.id,
                    "reason": "An experiment with these settings is already queued or running.",
                })
                continue
            experiment.args = args
            experiment.status = 'Queued'
            experiment.save(update_fields=['status', 'args'])
            queued.append(experiment)

    # Publish only after the commit, in creation order, so the worker's
    # Queued -> Running claim always sees committed rows.
    dispatched = 0
    try:
        for experiment in queued:
            run_db_script.delay(experiment.id)
            dispatched += 1
    except OperationalError:
        # Never leave a Queued row without a task: return the rest to Pending.
        SparkExperiment.objects.filter(
            pk__in=[experiment.pk for experiment in queued[dispatched:]], status='Queued',
        ).update(status='Pending')
        return JsonResponse({
            "error": (
                f"Experiment execution service is unavailable. {dispatched} of {len(queued)} "
                "experiments were queued; the rest are still pending."
            ),
            "queued": [experiment.id for experiment in queued[:dispatched]],
            "skipped": skipped,
        }, status=503)

    return JsonResponse({
        "message": f"{len(queued)} {'experiment' if len(queued) == 1 else 'experiments'} added to the queue.",
        "queued": [experiment.id for experiment in queued],
        "skipped": skipped,
    })


# POST: Cancel a pending, queued or running experiment
@api_view(['POST'])
@permission_classes([IsAuthenticated])
def cancel_experiment(request, experiment_id):
    experiments = SparkExperiment.objects.filter(id=experiment_id, user=request.user)
    if not experiments.exists():
        return JsonResponse({"error": "Experiment not found or access denied"}, status=404)

    # Update only while still active, so a run that finishes at the same
    # moment keeps its real outcome instead of being marked Cancelled.
    # A queued run is then never claimed by the worker; a running one is
    # stopped by the worker when it next checks the status.
    if not experiments.filter(status__in=('Pending', 'Queued', 'Running')).update(status='Cancelled'):
        return JsonResponse({"error": "Experiment is not currently running"}, status=400)

    return JsonResponse({
        "experiment_id": experiment_id,
        "status": "Cancelled",
        "message": "Experiment cancelled successfully",
    })

# POST: Cancel every Queued experiment of the current user. Running
# experiments are left to finish; cancel those one at a time.
@api_view(['POST'])
@permission_classes([IsAuthenticated])
def cancel_queued_experiments(request):
    # One conditional update: a row the worker claims at the same moment is
    # already Running and is not touched. Cancelled rows are never claimed.
    cancelled = SparkExperiment.objects.filter(user=request.user, status='Queued').update(status='Cancelled')
    return JsonResponse({
        "message": f"{cancelled} queued {'experiment' if cancelled == 1 else 'experiments'} cancelled.",
        "cancelled": cancelled,
    })


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def download_experiment_result(request, experiment_id):
    try:
        experiment = SparkExperiment.objects.get(id=experiment_id, user=request.user)
    except SparkExperiment.DoesNotExist:
        return JsonResponse({"error": "Experiment not found or access denied"}, status=404)

    if not _has_experiment_result(experiment): # use helper method for checking if the experiment has a result
        return JsonResponse({"error": "Result file not found"}, status=404)

    # Stream the storage-backed result as a download without loading the entire file into memory.
    return FileResponse(
        experiment.result.open('rb'),
        as_attachment=True,
        filename=os.path.basename(experiment.result.name),
    )


@api_view(['DELETE'])
@permission_classes([IsAuthenticated])
def delete_experiment(request, experiment_id):
    try:
        experiment = SparkExperiment.objects.get(id=experiment_id, user=request.user)
    except SparkExperiment.DoesNotExist:
        return JsonResponse({"error": "Experiment not found or access denied"}, status=404)

    if experiment.status == 'Running':
        # Spark jobs are not killed, so deleting the row would only orphan the job.
        return JsonResponse(
            {"error": "This experiment is running. Wait for it to finish before deleting it."},
            status=409,
        )

    if experiment.output:
        experiment.output.delete(save=False)

    if experiment.result:
        experiment.result.delete(save=False)

    experiment.delete()

    return JsonResponse({"message": "Experiment deleted successfully"}, status=200)
