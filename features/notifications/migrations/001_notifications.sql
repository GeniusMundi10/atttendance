-- PURPOSE: One row per message to a person about leave, corrections and work from home / field requests, written by triggers so every
-- code path (apply, decide, override, manager change) is covered; plus the phones that receive them as push notifications.
CREATE TABLE notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES access_employees(id),
  person_id uuid NOT NULL REFERENCES access_employees(id),
  topic text NOT NULL CHECK (topic IN ('leave','correction','wfh','field')),
  event text NOT NULL CHECK (event IN ('REQUEST','APPROVED','REJECTED','CHANGED')),
  source uuid NOT NULL,
  dates date[] NOT NULL,
  tx bigint NOT NULL DEFAULT txid_current(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz,
  pushed_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- The days of one request decided together are one message.
  UNIQUE (employee_id, source, event, tx)
);
CREATE INDEX notifications_person_idx ON notifications(employee_id, id DESC);
CREATE INDEX notifications_source_idx ON notifications(source) WHERE event = 'REQUEST' AND read_at IS NULL;
CREATE INDEX notifications_due_idx ON notifications(next_attempt_at, id) WHERE pushed_at IS NULL AND read_at IS NULL;

CREATE TABLE notification_devices (
  token text PRIMARY KEY CHECK (length(token) BETWEEN 20 AND 4096),
  employee_id uuid NOT NULL REFERENCES access_employees(id),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX notification_devices_person_idx ON notification_devices(employee_id);

CREATE FUNCTION notification_add(recipient uuid, person uuid, topic text, event text, source uuid, day date) RETURNS void LANGUAGE sql AS $$
  INSERT INTO notifications (employee_id, person_id, topic, event, source, dates) VALUES (recipient, person, topic, event, source, ARRAY[day])
  ON CONFLICT (employee_id, source, event, tx) DO UPDATE
    SET dates = (SELECT array_agg(DISTINCT d ORDER BY d) FROM unnest(notifications.dates || excluded.dates) d)
$$;

/* Arguments: topic ('' = from the row's kind), and the SQL of the id that groups the days of one request. */
CREATE FUNCTION notification_request_changed() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE n jsonb := to_jsonb(NEW); o jsonb; person uuid := NEW.employee_id; reviewer uuid; still boolean;
  topic text := CASE WHEN TG_ARGV[0] = '' THEN lower(to_jsonb(NEW) ->> 'kind') ELSE TG_ARGV[0] END;
  source uuid; was uuid;
BEGIN
  source := coalesce(n ->> 'batch_id', n ->> 'request_id', n ->> 'id')::uuid;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'PENDING' THEN
      FOR reviewer IN SELECT e.id FROM access_employees e WHERE e.active AND e.company = access_company_of(person) AND access_reviews(e.id, person) LOOP
        PERFORM notification_add(reviewer, person, topic, 'REQUEST', source, NEW.work_date);
      END LOOP;
    ELSIF NEW.status = 'APPROVED' THEN PERFORM notification_add(person, person, topic, 'APPROVED', source, NEW.work_date);
    END IF;
    RETURN NULL;
  END IF;
  o := to_jsonb(OLD);
  IF OLD.status <> NEW.status AND NEW.status IN ('APPROVED','REJECTED') THEN
    PERFORM notification_add(person, person, topic, NEW.status, source, NEW.work_date);
  ELSIF OLD.status = NEW.status AND NEW.status = 'APPROVED' AND (o ->> 'leave_type' IS DISTINCT FROM n ->> 'leave_type'
      OR o ->> 'proposed_in_at' IS DISTINCT FROM n ->> 'proposed_in_at' OR o ->> 'proposed_out_at' IS DISTINCT FROM n ->> 'proposed_out_at') THEN
    PERFORM notification_add(person, person, topic, 'CHANGED', source, NEW.work_date);
  END IF;
  -- Nothing of the request waits any more: the reviewer's message has done its job.
  IF OLD.status = 'PENDING' AND NEW.status <> 'PENDING' THEN
    was := coalesce(o ->> 'batch_id', o ->> 'request_id', o ->> 'id')::uuid;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE status = ''PENDING'' AND %s = $1)', TG_TABLE_NAME, TG_ARGV[1]) INTO still USING was;
    IF NOT still THEN UPDATE notifications SET read_at = clock_timestamp() WHERE notifications.source = was AND notifications.event = 'REQUEST' AND read_at IS NULL; END IF;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notification skipped (%)', SQLSTATE; -- a message must never stop the request itself
  RETURN NULL;
END $$;
CREATE TRIGGER notification_changed AFTER INSERT OR UPDATE ON leave_requests FOR EACH ROW EXECUTE FUNCTION notification_request_changed('leave', 'coalesce(batch_id, id)');
CREATE TRIGGER notification_changed AFTER INSERT OR UPDATE ON correction_days FOR EACH ROW EXECUTE FUNCTION notification_request_changed('correction', 'request_id');
CREATE TRIGGER notification_changed AFTER INSERT OR UPDATE ON attendance_field_requests FOR EACH ROW EXECUTE FUNCTION notification_request_changed('', 'batch_id');

/* What still waits moves with the person: the old manager's messages go, the new one is told. */
CREATE FUNCTION notification_reassign(person uuid) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM notifications n WHERE n.person_id = person AND n.event = 'REQUEST' AND n.read_at IS NULL AND NOT access_reviews(n.employee_id, person);
  PERFORM notification_add(e.id, person, w.topic, 'REQUEST', w.source, w.work_date)
    FROM (SELECT 'leave' AS topic, coalesce(batch_id, id) AS source, work_date FROM leave_requests WHERE employee_id = person AND status = 'PENDING'
          UNION ALL SELECT 'correction', request_id, work_date FROM correction_days WHERE employee_id = person AND status = 'PENDING'
          UNION ALL SELECT lower(kind), batch_id, work_date FROM attendance_field_requests WHERE employee_id = person AND status = 'PENDING') w
    JOIN access_employees e ON e.active AND e.company = access_company_of(person) AND access_reviews(e.id, person)
   WHERE NOT EXISTS (SELECT 1 FROM notifications x WHERE x.employee_id = e.id AND x.source = w.source AND x.event = 'REQUEST' AND x.read_at IS NULL AND x.tx <> txid_current());
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'notification skipped (%)', SQLSTATE;
END $$;
CREATE FUNCTION notification_manager_changed() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'access_manager_reports' THEN PERFORM notification_reassign(NEW.report_id);
  ELSE PERFORM notification_reassign(m.report_id) FROM access_manager_reports m WHERE m.manager_id = NEW.id AND m.active;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER notification_manager_changed AFTER INSERT OR UPDATE ON access_manager_reports FOR EACH ROW EXECUTE FUNCTION notification_manager_changed();
CREATE TRIGGER notification_manager_changed AFTER UPDATE OF active ON access_employees FOR EACH ROW WHEN (OLD.active IS DISTINCT FROM NEW.active)
  EXECUTE FUNCTION notification_manager_changed();

CREATE TRIGGER elt_live_changed AFTER INSERT OR UPDATE OR DELETE ON notifications FOR EACH ROW EXECUTE FUNCTION elt_live.changed('notification');
