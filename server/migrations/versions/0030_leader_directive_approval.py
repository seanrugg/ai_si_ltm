"""Leader directives that wait for approval (issue #548).

``directives.status`` may also be ``pending`` (held for the admin) or ``rejected``.
New nullable columns: ``released_at`` (when it went out; the hub's downlink keys
on it), ``decided_by`` and ``decision_reason``. Existing rows were released when
they were issued, so ``released_at`` is set to ``issued_at``. The swarm setting
lives in ``runtime_settings`` under ``swarm:<swarm id>`` (70 characters), so
``runtime_settings.key`` widens from 64 to 128. Nothing in ``records`` changes.

Revision ID: 0030
Revises: 0029
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

from server.models.base import UTCDateTime

# revision identifiers, used by Alembic.
revision = "0030"
down_revision = "0029"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column("runtime_settings", "key", type_=sa.String(128), existing_type=sa.String(64),
                    existing_nullable=False)
    op.add_column("directives", sa.Column("released_at", UTCDateTime, nullable=True))
    op.add_column("directives", sa.Column("decided_by", sa.String(128), nullable=True))
    op.add_column("directives", sa.Column("decision_reason", sa.Text(), nullable=True))
    op.execute("UPDATE directives SET released_at = issued_at")
    op.drop_constraint("ck_directives_status", "directives", type_="check")
    op.create_check_constraint("ck_directives_status", "directives",
                               "status IN ('pending', 'open', 'rejected', 'cancelled')")


def downgrade() -> None:
    # A held or rejected directive was never sent: on the way down it is cancelled.
    op.execute("UPDATE directives SET status = 'cancelled' WHERE status IN ('pending', 'rejected')")
    op.drop_constraint("ck_directives_status", "directives", type_="check")
    op.create_check_constraint("ck_directives_status", "directives", "status IN ('open', 'cancelled')")
    op.drop_column("directives", "decision_reason")
    op.drop_column("directives", "decided_by")
    op.drop_column("directives", "released_at")
    op.execute("DELETE FROM runtime_settings WHERE length(key) > 64")
    op.alter_column("runtime_settings", "key", type_=sa.String(64), existing_type=sa.String(128),
                    existing_nullable=False)
