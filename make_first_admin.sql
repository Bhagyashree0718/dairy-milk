-- 1. Authentication > Users > Add user (tick "Auto Confirm User").
-- 2. Put that email below and Run.
insert into public.staff(user_id, name, role)
select id, 'Owner', 'admin' from auth.users where email = 'CHANGE-ME@example.com';
