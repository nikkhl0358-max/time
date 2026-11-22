"""Durable, transaction-friendly deltas for manual timetable cells.

The legacy schedule-data-v2 JSON remains the base snapshot; ordinary cell
edits write only touched instIds to schedule_cell_overlay. A general project
save checkpoints the materialized project and clears the deltas in the *same*
transaction. This avoids transferring and rewriting a 55+ MiB project for
single-cell drag/drop while preserving the existing editor API and history.

No background compaction, destructive migration, or implicit retries.
"""
import json
import time


def encode_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def read_overlay(conn, store_key):
    rows = conn.execute(
        "SELECT inst_id, instance_json, assignment_json, is_locked, is_unplaced, instance_position "
        "FROM schedule_cell_overlay WHERE store_key=? ORDER BY instance_position, inst_id",
        (str(store_key),),
    ).fetchall()
    meta = conn.execute(
        "SELECT sync_meta_json, locked_json, unplaced_json, instance_order_json FROM schedule_overlay_meta WHERE store_key=?",
        (str(store_key),),
    ).fetchone()
    if rows and not meta:
        # The two tables are committed together. Inconsistency must be visible,
        # never silently read an outdated base schedule.
        raise RuntimeError("Schedule overlay data is missing its transaction marker")
    return rows, ({"sync": json.loads(meta[0]), "locked": json.loads(meta[1]),
                   "unplaced": json.loads(meta[2]), "instanceOrder": json.loads(meta[3])} if meta else None)


def materialize(project, rows, sync_meta):
    if not rows and not sync_meta:
        return project
    if not isinstance(project, dict):
        raise RuntimeError("Cannot apply schedule overlay to non-object project")
    base = project.get("schedule")
    if not isinstance(base, dict):
        raise RuntimeError("Cannot apply schedule overlay: base schedule is absent")
    schedule = dict(base)
    base_instances = list(base.get("instances") or [])
    by_id = {str(inst.get("instId")): inst for inst in base_instances
             if isinstance(inst, dict) and inst.get("instId")}
    order = [str(inst.get("instId")) for inst in base_instances
             if isinstance(inst, dict) and inst.get("instId")]
    assignment = dict(base.get("assignment") or {})
    locked = {str(sid) for sid in (base.get("locked") or [])}
    unplaced = {str(sid) for sid in (base.get("unplaced") or [])}
    newly_added = []
    for sid, instance_json, assignment_json, is_locked, is_unplaced, instance_position in rows:
        sid = str(sid)
        if instance_json is None:
            by_id.pop(sid, None)
            assignment.pop(sid, None)
            locked.discard(sid)
            unplaced.discard(sid)
            continue
        inst = json.loads(instance_json)
        if not isinstance(inst, dict) or str(inst.get("instId") or "") != sid:
            raise RuntimeError("Invalid schedule overlay instance for " + sid)
        if sid not in by_id:
            newly_added.append((int(instance_position), sid))
        by_id[sid] = inst
        if assignment_json is None:
            assignment.pop(sid, None)
        else:
            assignment[sid] = json.loads(assignment_json)
        if is_locked:
            locked.add(sid)
        else:
            locked.discard(sid)
        if is_unplaced:
            unplaced.add(sid)
        else:
            unplaced.discard(sid)
    seen = set()
    instance_ids = []
    intended_order = (sync_meta["instanceOrder"] if sync_meta is not None
                      else order + [sid for _, sid in sorted(newly_added)])
    for ident in intended_order:
        sid = str(ident)
        if sid in by_id and sid not in seen:
            instance_ids.append(sid)
            seen.add(sid)
    if seen != set(by_id):
        # An incomplete overlay would silently drop lessons from the UI. Fail
        # closed instead, so the original base and delta tables remain intact.
        raise RuntimeError("Schedule overlay instance list is incomplete")
    schedule["instances"] = [by_id[sid] for sid in instance_ids]
    valid_ids = set(by_id)
    schedule["assignment"] = {sid: val for sid, val in assignment.items() if sid in valid_ids}
    # The full ordered locked/unplaced ID lists are very small compared with
    # the project. Persisting them alongside the deltas preserves exact order
    # and also captures cleanup of orphaned IDs by _apply_schedule_patch_py.
    if sync_meta is not None:
        schedule["locked"] = [str(sid) for sid in sync_meta["locked"] if str(sid) in valid_ids]
        schedule["unplaced"] = [str(sid) for sid in sync_meta["unplaced"] if str(sid) in valid_ids and str(sid) not in schedule["assignment"]]
    else:
        schedule["locked"] = [sid for sid in instance_ids if sid in locked]
        schedule["unplaced"] = [sid for sid in instance_ids if sid in unplaced and sid not in schedule["assignment"]]
    result = dict(project)
    result["schedule"] = schedule
    if sync_meta is not None:
        result["_syncMeta"] = sync_meta["sync"]
    return result


def put_cells(conn, key, project, revisions, revision_meta_by_id):
    """Persist touched cell state and audit history in the caller's transaction.

    Caller must commit/rollback; never catch and ignore a revision-write failure.
    """
    schedule = project.get("schedule") or {}
    instances = list(schedule.get("instances") or [])
    by_id = {str(row.get("instId")): (idx, row)
             for idx, row in enumerate(instances)
             if isinstance(row, dict) and row.get("instId")}
    assignment = schedule.get("assignment") or {}
    locked = {str(x) for x in (schedule.get("locked") or [])}
    unplaced = {str(x) for x in (schedule.get("unplaced") or [])}
    stamp = time.time()
    for sid, revision in revisions.items():
        sid = str(sid)
        current = by_id.get(sid)
        instance_json = encode_json(current[1]) if current else None
        assignment_json = encode_json(assignment[sid]) if current and sid in assignment else None
        conn.execute(
            """INSERT INTO schedule_cell_overlay
                 (store_key,inst_id,instance_json,assignment_json,is_locked,is_unplaced,instance_position)
               VALUES(?,?,?,?,?,?,?)
               ON CONFLICT(store_key,inst_id) DO UPDATE SET
                 instance_json=excluded.instance_json,
                 assignment_json=excluded.assignment_json,
                 is_locked=excluded.is_locked,
                 is_unplaced=excluded.is_unplaced,
                 instance_position=excluded.instance_position""",
            (str(key), sid, instance_json, assignment_json,
             bool(current and sid in locked),
             bool(current and sid in unplaced),
             current[0] if current else -1),
        )
        info = revision_meta_by_id.get(sid) or {}
        by = str(info.get("by") or "Пользователь")
        session_id = str(info.get("sessionId") or "")
        request_id = str(info.get("requestId") or "")
        conn.execute(
            """INSERT INTO schedule_cell_revision(store_key,inst_id,revision,updated_at,updated_by,request_id)
               VALUES(?,?,?,?,?,?)
               ON CONFLICT(store_key,inst_id) DO UPDATE SET
                 revision=excluded.revision,updated_at=excluded.updated_at,
                 updated_by=excluded.updated_by,request_id=excluded.request_id""",
            (str(key), sid, int(revision), stamp, by, request_id),
        )
        conn.execute(
            "INSERT INTO schedule_cell_change_log(store_key,inst_id,revision,changed_at,changed_by,session_id,request_id) "
            "VALUES(?,?,?,?,?,?,?)",
            (str(key), sid, int(revision), stamp, by, session_id, request_id),
        )
    conn.execute(
        """INSERT INTO schedule_overlay_meta
             (store_key,sync_meta_json,locked_json,unplaced_json,instance_order_json,updated_at)
           VALUES(?,?,?,?,?,?) ON CONFLICT(store_key) DO UPDATE SET
             sync_meta_json=excluded.sync_meta_json,
             locked_json=excluded.locked_json,
             unplaced_json=excluded.unplaced_json,
             instance_order_json=excluded.instance_order_json,
             updated_at=excluded.updated_at""",
        (str(key), encode_json(project.get("_syncMeta") or {}),
         encode_json(schedule.get("locked") or []),
         encode_json(schedule.get("unplaced") or []),
         encode_json([str(x.get("instId")) for x in instances if isinstance(x, dict) and x.get("instId")]),
         stamp),
    )
    conn.execute(
        """DELETE FROM schedule_cell_change_log WHERE id IN (
             SELECT id FROM schedule_cell_change_log WHERE store_key=?
             ORDER BY id DESC LIMIT -1 OFFSET 20000
           )""",
        (str(key),),
    )


def clear_overlay(conn, store_key):
    """Only after the full materialized project has been written, same tx."""
    conn.execute("DELETE FROM schedule_cell_overlay WHERE store_key=?", (str(store_key),))
    conn.execute("DELETE FROM schedule_overlay_meta WHERE store_key=?", (str(store_key),))
