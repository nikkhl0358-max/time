"""Safe, explicit manual checkpoint of PostgreSQL cell deltas before rollback.

Run only during a maintenance window with no one editing. Reads are safe by
constraint; --checkpoint --confirm performs ONE transactional full-row update.
Never delete the overlay tables directly or restore an old code version while
uncheckpointed cell deltas exist.
"""
import argparse
import json
import os
import time

import schedule_overlay

LOCK_ID = 76255214001
KEY = 'schedule-data-v2'


def main():
    parser = argparse.ArgumentParser(description='Inspect/checkpoint durable schedule cell deltas')
    parser.add_argument('--checkpoint', action='store_true', help='Checkpoint full materialized schedule')
    parser.add_argument('--confirm', action='store_true', help='Explicitly confirm checkpoint after backup')
    args = parser.parse_args()
    if args.checkpoint != args.confirm:
        parser.error('Checkpoint requires BOTH --checkpoint and --confirm. Create a Timeweb DB backup first.')
    url = os.environ.get('DATABASE_URL', '').strip()
    if not url:
        parser.error('DATABASE_URL is missing')
    import psycopg
    with psycopg.connect(url, connect_timeout=10) as conn:
        if not args.checkpoint:
            rows = conn.execute('SELECT COUNT(*) FROM schedule_cell_overlay WHERE store_key=%s', (KEY,)).fetchone()
            meta = conn.execute('SELECT updated_at FROM schedule_overlay_meta WHERE store_key=%s', (KEY,)).fetchone()
            print('Pending cell IDs:', rows[0], 'Latest update:', time.ctime(meta[0]) if meta else 'none')
            return
        # Advisory lock matches app.py. The base-row lock also guarantees the
        # old and new project snapshots cannot interleave in this transaction.
        conn.execute('SELECT pg_advisory_xact_lock(%s)', (LOCK_ID,))
        row = conn.execute('SELECT value_json FROM kv_store WHERE key=%s FOR UPDATE', (KEY,)).fetchone()
        if row is None:
            raise RuntimeError('Refusing checkpoint: canonical working project is missing')
        cells, meta = schedule_overlay.read_overlay(conn, KEY)
        if not cells and meta is None:
            print('No pending deltas; no changes made.')
            return
        base = json.loads(row[0])
        current = schedule_overlay.materialize(base, cells, meta)
        serialized = schedule_overlay.encode_json(current)
        conn.execute('UPDATE kv_store SET value_json=%s,updated_at=%s WHERE key=%s',
                     (serialized, time.time(), KEY))
        schedule_overlay.clear_overlay(conn, KEY)
        conn.commit()
        print('Checkpoint committed: cell deltas=', len(cells), 'project bytes=', len(serialized.encode('utf-8')))
        print('You may now roll back the application code if editing is stopped.')


if __name__ == '__main__':
    main()
