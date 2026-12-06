update storage.buckets
set allowed_mime_types = array['image/webp', 'image/jpeg']
where id = 'listing-photos';
