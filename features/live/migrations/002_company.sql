-- PURPOSE: Scope operator live signals to the company: topic ops:<company>, joinable only by that company's active HR/Admin.
DROP FUNCTION IF EXISTS elt_live.signal(text, uuid);
CREATE OR REPLACE FUNCTION elt_live.signal(kind text, employee uuid, company text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE topic text; c text := coalesce(access_company_of(employee), company);
BEGIN
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN RETURN; END IF;
  FOR topic IN
    SELECT 'ops:' || c WHERE c IS NOT NULL
    UNION ALL
    SELECT 'user:' || auth_subject FROM access_subject_links WHERE employee_id = employee AND active
  LOOP
    EXECUTE 'SELECT realtime.send($1, $2, $3, true)' USING jsonb_build_object('kind', kind), 'changed', topic;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION elt_live.changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
BEGIN
  BEGIN
    PERFORM elt_live.signal(TG_ARGV[0], (r ->> 'employee_id')::uuid, r ->> 'company');
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION elt_live.can_join(topic text, uid text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN coalesce(
    topic = 'user:' || uid
    OR (topic LIKE 'ops:%' AND EXISTS (
      SELECT 1 FROM access_subject_links l
        JOIN access_employees e ON e.id = l.employee_id AND e.active AND e.company = substr(topic, 5)
        JOIN access_operator_roles r ON r.employee_id = e.id AND r.active
       WHERE l.auth_subject = uid AND l.active)),
    false);
END $$;

REVOKE ALL ON FUNCTION elt_live.signal(text, uuid, text) FROM PUBLIC;
