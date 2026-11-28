// Seed images (idempotent): listing photos from Pexels (free license) and generated initials avatars.
// Photos become the app's WebP variants at `<owner>/<listing>/<photo id>/w<width>.webp` in `listing-photos`;
// avatars at `<user>/avatar-seed.webp` in `avatars`. Objects already uploaded are skipped.
import sharp from "sharp";
import { createHash } from "node:crypto";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WIDTHS = [320, 640, 960, 1280]; // keep in sync with src/lib/images/variants.ts
const map = JSON.parse(readFileSync(new URL("./listing-photos.json", import.meta.url), "utf8"));
const cacheDir = join(tmpdir(), "ybuy-seed-images");
mkdirSync(cacheDir, { recursive: true });

const uuidFrom = (s) => {
  const h = createHash("sha1").update(s).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

async function download(pexelsId) {
  const file = join(cacheDir, `${pexelsId}.jpg`);
  if (!existsSync(file)) {
    const res = await fetch(`https://images.pexels.com/photos/${pexelsId}/pexels-photo-${pexelsId}.jpeg?auto=compress&cs=tinysrgb&w=1600`);
    if (!res.ok) throw new Error(`pexels ${pexelsId}: ${res.status}`);
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  return file;
}

async function exists(db, bucket, folder, name) {
  const { data } = await db.storage.from(bucket).list(folder, { search: name, limit: 1 });
  return Boolean(data?.some((o) => o.name === name));
}

/** rows: [{ index, listing: {id, owner_id} }] */
export async function seedListingPhotos(db, rows, log) {
  let uploaded = 0;
  for (const { index, listing } of rows) {
    const ids = map[String(index)] ?? [];
    const photos = [];
    for (const [position, pexelsId] of ids.entries()) {
      const key = `${listing.owner_id}/${listing.id}/${uuidFrom(`${listing.id}:${pexelsId}`)}`;
      const folder = key;
      if (!(await exists(db, "listing-photos", folder, "w1280.webp"))) {
        const src = await download(pexelsId);
        for (const w of WIDTHS) {
          const buf = await sharp(src).rotate().resize({ width: w, withoutEnlargement: false }).webp({ quality: 78 }).toBuffer();
          const { error } = await db.storage.from("listing-photos").upload(`${key}/w${w}.webp`, buf, { contentType: "image/webp", upsert: true, cacheControl: "31536000" });
          if (error) throw new Error(`upload ${key}: ${error.message}`);
        }
        uploaded += 1;
      }
      photos.push({ listing_id: listing.id, position, storage_path: key, alt_text: `${listing.title}, photo ${position + 1}` });
    }
    if (photos.length) {
      const { error } = await db.from("listing_photos").upsert(photos, { onConflict: "listing_id,position" });
      if (error) throw new Error(`photos ${listing.id}: ${error.message}`);
    }
    await db.from("listing_photos").delete().eq("listing_id", listing.id).gte("position", photos.length);
  }
  log(`Listing photos: ${uploaded} new photo(s) uploaded, ${rows.length} listings linked.`);
}

const PALETTE = ["#0f766e", "#7c3aed", "#b45309", "#be123c", "#1d4ed8", "#4d7c0f", "#c2410c", "#0e7490", "#a21caf", "#475569"];
export async function seedAvatars(db, users, log) {
  let uploaded = 0;
  for (const u of users) {
    const path = `${u.id}/avatar-seed.webp`;
    if (!(await exists(db, "avatars", u.id, "avatar-seed.webp"))) {
      const color = PALETTE[createHash("md5").update(u.id).digest()[0] % PALETTE.length];
      const initials = `${u.first[0]}${u.last[0]}`.toUpperCase();
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="${color}"/><text x="128" y="128" font-family="Arial, Helvetica, sans-serif" font-size="104" font-weight="700" fill="#fff" text-anchor="middle" dominant-baseline="central">${initials}</text></svg>`;
      const buf = await sharp(Buffer.from(svg)).webp({ quality: 85 }).toBuffer();
      const { error } = await db.storage.from("avatars").upload(path, buf, { contentType: "image/webp", upsert: true, cacheControl: "31536000" });
      if (error) throw new Error(`avatar ${u.id}: ${error.message}`);
      uploaded += 1;
    }
    const { error } = await db.from("profiles").update({ avatar_path: path }).eq("id", u.id).is("avatar_path", null);
    if (error) throw new Error(`avatar profile ${u.id}: ${error.message}`);
  }
  log(`Avatars: ${uploaded} new, ${users.length} accounts linked.`);
}
