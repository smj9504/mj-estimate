"""Migration hs20261208dr01 takes out cabinet_boxes.has_sink, which
ct20261208pn01 added and the Blind Corner Sink Base replaced: a database
that ran the first comes out as one that never had the column, with each
ticked base listed."""

import importlib.util
from pathlib import Path

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

VERSIONS = Path(__file__).resolve().parents[1] / "alembic" / "versions"


def _migration(name):
    spec = importlib.util.spec_from_file_location(name, VERSIONS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ADD = _migration("ct20261208pn01_countertop_shape_peninsula_corner_sink")
DROP = _migration("hs20261208dr01_drop_cabinet_box_has_sink")


def _run(engine, step):
    with engine.begin() as conn:
        with Operations.context(MigrationContext.configure(conn)):
            step()


def _columns(engine):
    return {c["name"] for c in sa.inspect(engine).get_columns("cabinet_boxes")}


def _kitchen(tmp_path):
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'kitchen.db'}")
    meta = sa.MetaData()
    sa.Table("cabinet_estimates", meta, sa.Column("id", sa.String, primary_key=True))
    sa.Table(
        "cabinet_boxes", meta,
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("estimate_id", sa.String),
        sa.Column("code", sa.String),
        sa.Column("width_inches", sa.Integer),
    )
    meta.create_all(engine)
    return engine


def test_it_drops_the_column_and_lists_each_ticked_base(tmp_path, capsys):
    engine = _kitchen(tmp_path)
    _run(engine, ADD.upgrade)
    with engine.begin() as conn:
        conn.execute(sa.text(
            "INSERT INTO cabinet_boxes (id, estimate_id, code, width_inches, has_sink) VALUES "
            "('a', 'e1', 'BBC45', 45, 1), ('b', 'e1', 'BBC42', 42, 0), ('c', 'e2', 'B36', 36, NULL)"
        ))

    _run(engine, DROP.upgrade)
    assert "has_sink" not in _columns(engine)
    out = capsys.readouterr().out
    assert 'estimate e1, BBC45 (45"W) had a sink ticked' in out
    assert "BBC42" not in out and "B36" not in out
    with engine.connect() as conn:
        assert conn.execute(sa.text("SELECT count(*) FROM cabinet_boxes")).scalar() == 3


def test_it_does_nothing_where_the_column_never_was_and_puts_it_back_on_downgrade(tmp_path):
    engine = _kitchen(tmp_path)
    _run(engine, DROP.upgrade)
    assert "has_sink" not in _columns(engine)
    _run(engine, DROP.downgrade)
    assert "has_sink" in _columns(engine)
