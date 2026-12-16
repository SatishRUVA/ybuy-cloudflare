update public.platform_config
set search_page_size = 12,
    search_max_page_size = greatest(search_max_page_size, 12);
