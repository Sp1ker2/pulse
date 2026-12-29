-- New names of the demo monitors in a database that was filled before. A name
-- that somebody has changed by hand (it differs from the first one) stays.
UPDATE monitors m SET name = v.name
FROM (VALUES ('auth', 'Авторизація'), ('search', 'Пошук'), ('media', 'Зображення'), ('partners', 'API партнерів')) AS v (key, name)
WHERE m.demo_service = v.key AND EXISTS (
    SELECT FROM audit_log a
    WHERE a.actor = 'system' AND a.action = 'create' AND a.entity = 'monitor' AND a.entity_id = m.id AND a.details ->> 'name' = m.name
);
