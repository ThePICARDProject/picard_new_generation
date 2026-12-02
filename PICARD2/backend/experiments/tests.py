import json
import shlex
import shutil
import tempfile
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import MagicMock, Mock, patch

from django.contrib.auth.models import User
from django.core.files.base import ContentFile
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.test import TestCase, SimpleTestCase, override_settings
from django.urls import reverse
from kombu.exceptions import OperationalError
from rest_framework.test import APIClient

from datasets.models import CSVDataset
from scripts.models import Script

from .models import PUBLIC, SparkExperiment
from .tasks import run_db_script
from .test_commands import without_resource_options


EXAMPLES = Path(__file__).resolve().parents[1] / 'scripts' / 'manifests'


class RunExperimentTests(TestCase):
    def setUp(self):
        self.media_root = tempfile.mkdtemp()
        self.media_override = override_settings(MEDIA_ROOT=self.media_root)
        self.media_override.enable()
        self.addCleanup(self.media_override.disable)
        self.addCleanup(shutil.rmtree, self.media_root)

        self.user = User.objects.create_user(username='rerun-user')
        self.script = Script.objects.create(
            user=self.user,
            name='algorithm.py',
            file_type=Script.PYTHON,
            file='files/scripts/algorithm.py',
        )
        self.dataset = CSVDataset.objects.create(
            user=self.user,
            name='dataset.csv',
            file='files/datasets/dataset.csv',
        )
        self.experiment = SparkExperiment.objects.create(
            user=self.user,
            script=self.script,
            dataset=self.dataset,
            status='Failed',
        )
        self.experiment.output.save('output.txt', ContentFile('previous failure'), save=False)
        self.experiment.result.save('result.txt', ContentFile('previous result'), save=True)

        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.url = reverse('run_experiment', args=[self.experiment.id])

    def queue(self):
        # The worker only claims Queued rows, as the run endpoints leave them.
        SparkExperiment.objects.filter(pk=self.experiment.pk).update(status='Queued')

    def test_comparison_fields_are_available_on_list_and_detail_for_owned_runs(self):
        self.experiment.status = 'Success'
        self.experiment.args = "'custom value'"
        self.experiment.param_values = {'trees': 0}
        self.experiment.save()
        standalone = SparkExperiment.objects.create(
            user=self.user,
            script=self.script,
            dataset=self.dataset,
            status='Success',
            args='10',
        )

        listing = self.client.get(reverse('list_experiments'))
        self.assertEqual(listing.status_code, 200)
        runs = {run['id']: run for run in listing.json()}
        run = runs[str(self.experiment.id)]
        self.assertEqual(run['script_id'], str(self.script.id))
        self.assertEqual(run['dataset_id'], str(self.dataset.id))
        self.assertEqual(run['args'], "'custom value'")
        self.assertEqual(run['param_values'], {'trees': 0})
        self.assertTrue(run['has_result'])
        self.assertEqual(run['result_url'], f'/experiments/{self.experiment.id}/result/')
        self.assertIsNone(runs[str(standalone.id)]['param_values'])

        detail = self.client.get(reverse('get_experiment', args=[self.experiment.id]))
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json()['args'], "'custom value'")
        self.assertEqual(detail.json()['param_values'], {'trees': 0})

        other_client = APIClient()
        other_client.force_authenticate(User.objects.create_user(username='another-user'))
        self.assertEqual(other_client.get(reverse('get_experiment', args=[self.experiment.id])).status_code, 404)
        self.assertEqual(
            other_client.get(reverse('download_experiment_result', args=[self.experiment.id])).status_code,
            404,
        )

    @patch('experiments.views.run_db_script.delay')
    def test_rerun_is_queued_without_discarding_artifacts(self, delay):
        response = self.client.post(self.url)

        self.assertEqual(response.status_code, 200)
        self.experiment.refresh_from_db()
        self.assertEqual(self.experiment.status, 'Queued')
        self.assertTrue(self.experiment.output.storage.exists(self.experiment.output.name))
        self.assertTrue(self.experiment.result.storage.exists(self.experiment.result.name))
        delay.assert_called_once_with(self.experiment.id)

    @patch(
        'experiments.views.run_db_script.delay',
        side_effect=OperationalError('broker unavailable'),
    )
    def test_broker_failure_returns_json_and_restores_failed_run(self, delay):
        output_name = self.experiment.output.name
        result_name = self.experiment.result.name

        response = self.client.post(self.url)

        self.assertEqual(response.status_code, 503)
        self.assertEqual(
            response.json(),
            {'error': 'Experiment execution service is unavailable. Please try again shortly.'},
        )
        self.experiment.refresh_from_db()
        self.assertEqual(self.experiment.status, 'Failed')
        self.assertEqual(self.experiment.output.name, output_name)
        self.assertEqual(self.experiment.result.name, result_name)
        self.assertTrue(self.experiment.output.storage.exists(output_name))
        self.assertTrue(self.experiment.result.storage.exists(result_name))

    @patch('experiments.tasks.subprocess.Popen')
    def test_worker_replaces_artifacts_after_accepting_rerun(self, popen):
        old_output_name = self.experiment.output.name
        old_result_name = self.experiment.result.name
        stale_result_directory = (
            Path(self.media_root) / f'results_{self.experiment.id}.txt'
        )
        stale_result_directory.mkdir()
        (stale_result_directory / 'incomplete-result').write_text('stale')
        process = MagicMock()
        process.stdout.readline.side_effect = ['new attempt output\n', '']
        process.returncode = 1
        popen.return_value = process

        self.queue()
        with patch('experiments.tasks.SHARED_DIR', self.media_root):
            run_db_script(self.experiment.id)

        self.experiment.refresh_from_db()
        self.assertEqual(self.experiment.status, 'Failed')
        self.assertEqual(self.experiment.output.name, old_output_name)
        self.assertFalse(self.experiment.result.name)
        self.assertFalse(self.experiment.result.storage.exists(old_result_name))
        self.assertFalse(stale_result_directory.exists())
        with self.experiment.output.open('r') as output_file:
            output = output_file.read()
        self.assertIn('new attempt output', output)
        self.assertNotIn('previous failure', output)

    def test_codrift_requires_all_seven_arguments(self):
        codrift = Script.objects.create(
            user=self.user,
            name='codrift_2.12-1.0.jar',
            file_type=Script.JAR,
            file='files/scripts/codrift.jar',
            main_class='edu.fsu.driver.CoDRIFt',
            algorithm_config=json.loads((EXAMPLES / 'codrift.json').read_text()),
        )

        response = self.client.post(
            reverse('create_experiment'),
            {
                'script_id': str(codrift.id),
                'dataset_id': str(self.dataset.id),
                'args': '',
            },
            format='json',
        )

        self.assertEqual(response.status_code, 400)
        self.assertIn('requires 7 arguments', response.json()['error'])

    def test_codrift_recommendation_is_exposed_and_accepted(self):
        codrift = Script.objects.create(
            user=self.user,
            name='CoDRIFT',
            file_type=Script.JAR,
            file='files/scripts/codrift.jar',
            main_class='edu.fsu.driver.CoDRIFt',
            algorithm_config=json.loads((EXAMPLES / 'codrift.json').read_text()),
        )

        scripts_response = self.client.get(reverse('list_scripts'))
        script_data = next(
            script for script in scripts_response.json()
            if script['id'] == str(codrift.id)
        )
        self.assertTrue(script_data['arguments_required'])
        self.assertEqual(script_data['recommended_args'], '2 10 gini 5 32 70 1')

        create_response = self.client.post(
            reverse('create_experiment'),
            {
                'script_id': str(codrift.id),
                'dataset_id': str(self.dataset.id),
                'args': '2 10 GINI 5 32 70 1',
            },
            format='json',
        )

        self.assertEqual(create_response.status_code, 201)
        experiment = SparkExperiment.objects.get(id=create_response.json()['experiment_id'])
        self.assertEqual(experiment.args, '2 10 gini 5 32 70 1')

    @patch('experiments.views.run_db_script.delay')
    def test_new_classifier_upload_to_queue_without_application_changes(self, delay):
        # Register an unrelated algorithm through the same API the browser uses.
        config = {'protocol': 'spark-classification-v1', 'parameters': [
            {'name': 'title', 'type': 'string', 'default': "A user's model"},
        ]}
        response = self.client.post('/scripts/upload/', {
            'script': SimpleUploadedFile('new_classifier.py', b'print("example")'),
            'algorithm_manifest': SimpleUploadedFile('new_classifier.json', json.dumps(config).encode()),
        }, format='multipart')
        self.assertEqual(response.status_code, 200)
        script_id = response.json()['script_id']
        listed = next(script for script in self.client.get(reverse('list_scripts')).json() if script['id'] == script_id)
        self.assertEqual(listed['algorithm_config'], config)
        response = self.client.post(reverse('create_experiment'), {
            'script_id': script_id, 'dataset_id': str(self.dataset.id), 'args': ["A user's model"],
        }, format='json')
        self.assertEqual(response.status_code, 201)
        experiment = SparkExperiment.objects.get(id=response.json()['experiment_id'])
        self.assertEqual(shlex.split(experiment.args), ["A user's model"])
        response = self.client.post(reverse('run_experiment', args=[experiment.id]))
        self.assertEqual(response.status_code, 200)
        delay.assert_called_once_with(experiment.id)

    @patch('experiments.views.run_db_script.delay')
    def test_saved_arguments_are_validated_before_queueing(self, delay):
        self.script.algorithm_config = json.loads((EXAMPLES / 'supervisedmlrf.json').read_text())
        self.script.save()
        response = self.client.post(self.url)
        self.assertEqual(response.status_code, 400)
        delay.assert_not_called()
        self.experiment.refresh_from_db()
        self.assertEqual(self.experiment.status, 'Failed')

    @patch('experiments.tasks.subprocess.Popen')
    def test_classifier_results_are_imported_in_filename_order(self, popen):
        self.script.algorithm_config = {'protocol': 'spark-classification-v1', 'parameters': []}
        self.script.save()

        def write_report(command, **kwargs):
            # Act like an algorithm honoring the directory/name contract.
            # The dataset, result directory, and result name follow the script.
            position = command.index(self.script.get_absolute_file_path())
            self.assertEqual(command[position + 1], self.dataset.get_absolute_file_path())
            directory = Path(command[position + 2]) / command[position + 3]
            directory.mkdir()
            (directory / 'part-00001').write_text('second\n')
            (directory / 'part-00000').write_text('first\n')
            (directory / '_SUCCESS').touch()
            process = Mock(returncode=0)
            process.stdout.readline.return_value = ''
            return process

        popen.side_effect = write_report
        self.queue()
        with patch('experiments.tasks.SHARED_DIR', self.media_root):
            run_db_script(self.experiment.id)
        self.experiment.refresh_from_db()
        self.assertEqual(self.experiment.status, 'Success')
        with self.experiment.result.open('rb') as result:
            self.assertEqual(result.read(), b'first\nsecond\n')
        self.assertFalse((Path(self.media_root) / f'results_{self.experiment.id}.txt').exists())

    @patch('experiments.tasks.subprocess.Popen')
    def test_classifier_without_a_report_is_failed(self, popen):
        self.script.algorithm_config = {'protocol': 'spark-classification-v1', 'parameters': []}
        self.script.save()
        popen.return_value = Mock(returncode=0)
        popen.return_value.stdout.readline.return_value = ''
        self.queue()
        with patch('experiments.tasks.SHARED_DIR', self.media_root):
            run_db_script(self.experiment.id)
        self.experiment.refresh_from_db()
        self.assertEqual(self.experiment.status, 'Failed')
        self.assertFalse(self.experiment.result.name)


MLRF = json.loads((EXAMPLES / 'supervisedmlrf.json').read_text())


@override_settings(MAX_EXPERIMENTS_PER_REQUEST=100)
class CreateExperimentsFromParameterValuesTests(TestCase):
    """Several values for a parameter make one ordinary experiment per combination."""

    def setUp(self):
        self.user = User.objects.create_user(username='creator')
        self.script = Script.objects.create(
            user=self.user, name='SupervisedMLRF', file_type=Script.JAR, file='files/scripts/mlrf.jar',
            main_class='edu.wvu.rascl.driver.SupervisedMLRF', algorithm_config=MLRF,
        )
        self.dataset = CSVDataset.objects.create(user=self.user, name='d.csv', file='files/datasets/d.csv')
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def create(self, **overrides):
        body = {
            'script_id': str(self.script.id),
            'dataset_id': str(self.dataset.id),
            'parameters': {'numTrees': [10, 20, 30], 'impurity': ['gini', 'entropy']},
            **overrides,
        }
        with patch('experiments.views.run_db_script.delay') as delay:
            response = self.client.post(reverse('create_experiment'), body, format='json')
        delay.assert_not_called()
        return response

    def test_one_pending_experiment_per_combination_in_manifest_order(self):
        response = self.create()
        self.assertEqual(response.status_code, 201, response.content)
        ids = response.json()['experiment_ids']
        self.assertEqual(len(ids), 6)
        self.assertEqual(response.json()['experiment_id'], ids[0])
        experiments = {str(experiment.id): experiment for experiment in SparkExperiment.objects.all()}
        self.assertEqual(set(experiments), set(ids))
        created = [experiments[experiment_id] for experiment_id in ids]
        self.assertTrue(all(experiment.status == 'Pending' and experiment.user == self.user for experiment in created))
        # numTrees precedes impurity in the manifest, so impurity changes fastest.
        self.assertEqual(
            [(experiment.param_values['numTrees'], experiment.param_values['impurity']) for experiment in created],
            [('10', 'gini'), ('10', 'entropy'), ('20', 'gini'), ('20', 'entropy'), ('30', 'gini'), ('30', 'entropy')],
        )
        self.assertEqual(created[0].args, '2 10 gini 5 32 70')

    def test_ranges_grid_search_format_and_fixed_values(self):
        response = self.create(parameters={'numTrees': {'start': 10, 'stop': 30, 'step': 10}})
        self.assertEqual(len(response.json()['experiment_ids']), 3)
        response = self.create(parameters={'parameters': {'maxDepth': [4, 6]}})
        self.assertEqual(len(response.json()['experiment_ids']), 2)
        response = self.create(parameters={'maxDepth': 7})
        self.assertEqual(response.status_code, 201)
        experiment = SparkExperiment.objects.get(id=response.json()['experiment_id'])
        self.assertEqual(experiment.args, '2 10 gini 7 32 70')

    def test_invalid_values_are_rejected_without_creating_anything(self):
        for parameters in ({'numTrees': [0, 10]}, {'unknown': [1]}, {'impurity': ['gini', 'variance']}, ['not', 'an', 'object']):
            with self.subTest(parameters=parameters):
                response = self.create(parameters=parameters)
                self.assertEqual(response.status_code, 400)
        self.assertIn('numTrees', self.create(parameters={'numTrees': [0]}).json()['errors'])
        self.assertFalse(SparkExperiment.objects.exists())

    def test_limit_on_experiments_per_request(self):
        with override_settings(MAX_EXPERIMENTS_PER_REQUEST=5):
            response = self.create()
        self.assertEqual(response.status_code, 400)
        self.assertIn('limit is 5', response.json()['error'])
        self.assertFalse(SparkExperiment.objects.exists())

    def test_algorithm_without_settings_file_cannot_take_parameter_values(self):
        self.script.algorithm_config = None
        self.script.save()
        self.assertEqual(self.create().status_code, 400)
        self.assertFalse(SparkExperiment.objects.exists())

    def test_assets_must_be_owned_or_public(self):
        other = User.objects.create_user(username='someone-else')
        other_client = APIClient()
        other_client.force_authenticate(other)
        body = {'script_id': str(self.script.id), 'dataset_id': str(self.dataset.id), 'parameters': {'numTrees': [10, 20]}}
        self.assertEqual(other_client.post(reverse('create_experiment'), body, format='json').status_code, 404)
        Script.objects.filter(pk=self.script.pk).update(access_level=PUBLIC)
        CSVDataset.objects.filter(pk=self.dataset.pk).update(access_level=PUBLIC)
        response = other_client.post(reverse('create_experiment'), body, format='json')
        self.assertEqual(response.status_code, 201)
        self.assertTrue(all(experiment.user == other for experiment in SparkExperiment.objects.all()))

    def test_malformed_ids_are_not_found(self):
        self.assertEqual(self.create(script_id='not-a-uuid').status_code, 404)
        response = self.create(dataset_id='not-a-uuid')
        self.assertEqual(response.status_code, 404)
        self.assertIn('Dataset', response.json()['error'])

    def test_unauthenticated_requests_are_refused(self):
        response = APIClient().post(reverse('create_experiment'), {}, format='json')
        self.assertIn(response.status_code, (401, 403))


class SparkCommandTests(SimpleTestCase):
    def test_main_class_precedes_jar_and_quoted_arguments_are_forwarded(self):
        self.check_command('jar', 'example.Driver', [
            'spark-submit', '--master', 'spark://spark-master:7077',
            '--class', 'example.Driver', '/scripts/job.jar', '/data/input.csv',
        ])

    def test_python_has_no_class_option(self):
        self.check_command('py', '', [
            'spark-submit', '--master', 'spark://spark-master:7077',
            '/scripts/job.py', '/data/input.csv',
        ])

    def check_command(self, file_type, main_class, prefix):
        with TemporaryDirectory() as directory:
            experiment = Mock(id='demo', args='2 10 gini 5 32 70 1 "two words"')
            experiment.script.file_type = file_type
            experiment.script.algorithm_config = None
            experiment.script.main_class = main_class
            experiment.script.get_absolute_file_path.return_value = f'/scripts/job.{file_type}'
            experiment.dataset.get_absolute_file_path.return_value = '/data/input.csv'
            experiment.get_absolute_output_path.return_value = str(Path(directory) / 'output.txt')
            process = Mock(returncode=0)
            process.stdout.readline.return_value = ''
            with patch('experiments.tasks.SparkExperiment.objects') as objects, \
                    patch('experiments.tasks.SHARED_DIR', directory), \
                    patch('experiments.tasks.subprocess.Popen', return_value=process) as popen:
                objects.select_related.return_value.get.return_value = experiment
                run_db_script('demo')
            self.assertEqual(without_resource_options(popen.call_args.args[0]), prefix + [
                # Scripts without a manifest receive the complete result path.
                str(Path(directory) / 'results_demo.txt'), '2', '10', 'gini', '5', '32', '70', '1', 'two words',
            ])
            self.assertEqual(experiment.status, 'Success')


class PipelineSafetyTests(TestCase):
    def setUp(self):
        self.media_root = tempfile.mkdtemp()
        self.media_override = override_settings(MEDIA_ROOT=self.media_root)
        self.media_override.enable()
        self.addCleanup(self.media_override.disable)
        self.addCleanup(shutil.rmtree, self.media_root)
        self.user = User.objects.create_user(username='safety-user')
        self.script = Script.objects.create(
            user=self.user, name='algorithm.py', file_type=Script.PYTHON, file='files/scripts/algorithm.py',
        )
        self.dataset = CSVDataset.objects.create(user=self.user, name='d.csv', file='files/datasets/d.csv')
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def make(self, status):
        return SparkExperiment.objects.create(
            user=self.user, script=self.script, dataset=self.dataset, status=status,
        )

    def run_worker(self, experiment, popen_side_effect=None):
        process = Mock(returncode=0)
        process.stdout.readline.return_value = ''
        with patch('experiments.tasks.SHARED_DIR', self.media_root), \
                patch('experiments.tasks.subprocess.Popen', return_value=process,
                      side_effect=popen_side_effect) as popen:
            run_db_script(experiment.id)
        return popen

    def test_worker_skips_rows_that_are_not_queued(self):
        for status in ('Cancelled', 'Running', 'Success', 'Failed', 'Pending'):
            with self.subTest(status=status):
                experiment = self.make(status)
                popen = self.run_worker(experiment)
                popen.assert_not_called()
                experiment.refresh_from_db()
                self.assertEqual(experiment.status, status)

    def test_worker_ignores_missing_rows(self):
        experiment = self.make('Queued')
        experiment.delete()
        self.run_worker(experiment).assert_not_called()

    def test_row_deleted_mid_run_is_not_recreated(self):
        experiment = self.make('Queued')

        def delete_then_finish(command, **kwargs):
            SparkExperiment.objects.filter(pk=experiment.pk).delete()
            process = Mock(returncode=0)
            process.stdout.readline.return_value = ''
            return process

        self.run_worker(experiment, delete_then_finish)
        self.assertFalse(SparkExperiment.objects.filter(pk=experiment.pk).exists())
        self.assertFalse((Path(self.media_root) / 'files' / 'output' / f'{experiment.id}.txt').exists())

    def test_running_experiment_cannot_be_deleted(self):
        experiment = self.make('Running')
        response = self.client.delete(reverse('delete_experiment', args=[experiment.id]))
        self.assertEqual(response.status_code, 409)
        self.assertTrue(SparkExperiment.objects.filter(pk=experiment.pk).exists())
        finished = self.make('Failed')
        response = self.client.delete(reverse('delete_experiment', args=[finished.id]))
        self.assertEqual(response.status_code, 200)

    def test_cancel_marks_active_experiments_cancelled(self):
        for status in ('Pending', 'Queued', 'Running'):
            with self.subTest(status=status):
                experiment = self.make(status)
                response = self.client.post(reverse('cancel_experiment', args=[experiment.id]))
                self.assertEqual(response.status_code, 200)
                experiment.refresh_from_db()
                self.assertEqual(experiment.status, 'Cancelled')

    def test_cancel_rejects_finished_and_foreign_experiments(self):
        for status in ('Success', 'Failed', 'Cancelled'):
            with self.subTest(status=status):
                experiment = self.make(status)
                response = self.client.post(reverse('cancel_experiment', args=[experiment.id]))
                self.assertEqual(response.status_code, 400)
                experiment.refresh_from_db()
                self.assertEqual(experiment.status, status)
        other = User.objects.create_user(username='someone-else')
        foreign = SparkExperiment.objects.create(user=other, script=self.script, status='Running')
        response = self.client.post(reverse('cancel_experiment', args=[foreign.id]))
        self.assertEqual(response.status_code, 404)
        foreign.refresh_from_db()
        self.assertEqual(foreign.status, 'Running')

    def test_worker_stops_a_run_cancelled_mid_execution(self):
        experiment = self.make('Queued')
        process = Mock(returncode=-15)

        def cancel_then_log():
            SparkExperiment.objects.filter(pk=experiment.pk).update(status='Cancelled')
            return 'spark log line\n'

        process.stdout.readline.side_effect = cancel_then_log
        self.run_worker(experiment, lambda command, **kwargs: process)
        process.terminate.assert_called_once()
        experiment.refresh_from_db()
        self.assertEqual(experiment.status, 'Cancelled')
        self.assertIn('cancelled by user', experiment.output.read().decode())

    def test_rerun_is_published_after_commit(self):
        experiment = self.make('Failed')
        seen = []
        with patch('experiments.views.run_db_script.delay',
                   side_effect=lambda pk: seen.append(SparkExperiment.objects.get(pk=pk).status)):
            response = self.client.post(reverse('run_experiment', args=[experiment.id]))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(seen, ['Queued'])

    def make_pending(self, args):
        return SparkExperiment.objects.create(
            user=self.user, script=self.script, dataset=self.dataset, status='Pending', args=args,
        )

    def test_queue_all_pending_queues_oldest_first_after_commit(self):
        first, second = self.make_pending('1'), self.make_pending('2')
        finished = self.make('Failed')
        other_user = User.objects.create_user(username='other-queue-user')
        foreign = SparkExperiment.objects.create(
            user=other_user, script=self.script, dataset=self.dataset, status='Pending',
        )
        seen = []
        with patch('experiments.views.run_db_script.delay',
                   side_effect=lambda pk: seen.append((pk, SparkExperiment.objects.get(pk=pk).status))):
            response = self.client.post(reverse('run_pending_experiments'))
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()['queued'], [str(first.id), str(second.id)])
        self.assertEqual(seen, [(first.id, 'Queued'), (second.id, 'Queued')])
        for experiment, status in ((finished, 'Failed'), (foreign, 'Pending')):
            experiment.refresh_from_db()
            self.assertEqual(experiment.status, status)

    def test_queue_all_pending_skips_duplicates_of_active_experiments(self):
        self.make_pending('same')
        duplicate = self.make_pending('same')
        SparkExperiment.objects.create(
            user=self.user, script=self.script, dataset=self.dataset, status='Queued', args='active',
        )
        blocked = self.make_pending('active')
        with patch('experiments.views.run_db_script.delay') as delay:
            response = self.client.post(reverse('run_pending_experiments'))
        self.assertEqual(delay.call_count, 1)
        skipped = {item['experiment_id'] for item in response.json()['skipped']}
        self.assertEqual(skipped, {str(duplicate.id), str(blocked.id)})
        duplicate.refresh_from_db()
        self.assertEqual(duplicate.status, 'Pending')

    def test_queue_all_pending_returns_undispatched_rows_to_pending(self):
        first, second = self.make_pending('1'), self.make_pending('2')
        with patch('experiments.views.run_db_script.delay', side_effect=[None, OperationalError('down')]):
            response = self.client.post(reverse('run_pending_experiments'))
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()['queued'], [str(first.id)])
        first.refresh_from_db()
        second.refresh_from_db()
        self.assertEqual((first.status, second.status), ('Queued', 'Pending'))

    def test_queue_all_pending_with_nothing_pending(self):
        with patch('experiments.views.run_db_script.delay') as delay:
            response = self.client.post(reverse('run_pending_experiments'))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['queued'], [])
        delay.assert_not_called()

    def test_cancel_all_queued_leaves_running_finished_and_foreign_rows(self):
        queued_a, queued_b = self.make('Queued'), self.make('Queued')
        running, pending, finished = self.make('Running'), self.make('Pending'), self.make('Success')
        foreign = SparkExperiment.objects.create(
            user=User.objects.create_user(username='other-cancel-user'),
            script=self.script, dataset=self.dataset, status='Queued',
        )
        response = self.client.post(reverse('cancel_queued_experiments'))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['cancelled'], 2)
        expected = {
            queued_a: 'Cancelled', queued_b: 'Cancelled', running: 'Running',
            pending: 'Pending', finished: 'Success', foreign: 'Queued',
        }
        for experiment, status in expected.items():
            experiment.refresh_from_db()
            self.assertEqual(experiment.status, status)

    def test_bulk_endpoints_require_authentication(self):
        for name in ('run_pending_experiments', 'cancel_queued_experiments'):
            self.assertIn(APIClient().post(reverse(name)).status_code, (401, 403))

    def test_reconcile_lists_by_default_and_fails_on_request(self):
        stuck = self.make('Running')
        SparkExperiment.objects.filter(pk=stuck.pk).update(created_at=stuck.created_at.replace(year=2000))
        fresh = self.make('Queued')
        out = StringIO()
        call_command('reconcile_experiments', stdout=out)
        self.assertIn(str(stuck.id), out.getvalue())
        self.assertNotIn(str(fresh.id), out.getvalue())
        stuck.refresh_from_db()
        self.assertEqual(stuck.status, 'Running')
        call_command('reconcile_experiments', '--fail', stdout=StringIO())
        stuck.refresh_from_db()
        fresh.refresh_from_db()
        self.assertEqual((stuck.status, fresh.status), ('Failed', 'Queued'))
