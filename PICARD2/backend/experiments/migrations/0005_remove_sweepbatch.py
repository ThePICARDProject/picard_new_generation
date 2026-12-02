# Experiments created from several parameter values are ordinary experiments;
# the separate grouping record (SweepBatch) and its fields are removed.
# param_values stays on each experiment.

from django.db import migrations


class Migration(migrations.Migration):

    dependencies = [
        ('experiments', '0004_sweepbatch'),
    ]

    operations = [
        # Drop the constraint and index that include `batch` before the column.
        migrations.RemoveConstraint(
            model_name='sparkexperiment',
            name='unique_sweep_index_per_batch',
        ),
        migrations.RemoveIndex(
            model_name='sparkexperiment',
            name='experiment_batch_status_idx',
        ),
        migrations.RemoveField(
            model_name='sparkexperiment',
            name='batch',
        ),
        migrations.RemoveField(
            model_name='sparkexperiment',
            name='sweep_index',
        ),
        migrations.DeleteModel(
            name='SweepBatch',
        ),
    ]
