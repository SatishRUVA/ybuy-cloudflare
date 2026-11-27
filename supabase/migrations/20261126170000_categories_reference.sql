-- =============================================================================================
-- Categories: reference data, owned by migrations (not by the dev seed). Idempotent: re-running
-- updates names, icons and order by slug and never duplicates rows or changes ids.
-- =============================================================================================

insert into public.categories (slug, name, icon, sort_order, is_active) values
  ('tools', 'Tools', 'wrench', 0, true),
  ('outdoors', 'Outdoors & camping', 'tent', 1, true),
  ('party', 'Party & events', 'party-popper', 2, true),
  ('photo-video', 'Photo & video', 'camera', 3, true),
  ('kitchen', 'Kitchen', 'chef-hat', 4, true),
  ('sports', 'Sports & fitness', 'dumbbell', 5, true),
  ('garden', 'Garden & yard', 'flower-2', 6, true),
  ('music', 'Music & audio', 'music', 7, true)
on conflict (slug) do update
  set name = excluded.name,
      icon = excluded.icon,
      sort_order = excluded.sort_order,
      is_active = excluded.is_active;
