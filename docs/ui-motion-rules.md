# UI and motion rules

Applies to every customer screen (Phase 14 onward). Staff portals (/admin, /control, /data-portal) use the
"Staff" column only. Presets live in `src/lib/ui/motion.ts` (`snappy`, `soft`); never hand-tune new springs.

Motion exists to show **what changed, where it came from, and that an action worked**. If an animation does
none of those, leave it out.

## 1. UX rules (always)

| Rule | What it means here |
|---|---|
| Chunking | Group long inputs and info: card/phone/code fields in groups, booking summary in short blocks, wizard steps of 3–5 fields. |
| Inline validation | Validate on blur or submit, never on every keystroke. Message sits under the field, says how to fix it. Keep typed values on error. |
| Progressive disclosure | Show the next decision only. Extra filters behind "More filters"; rare settings in Account; risky actions show a "What happens" list in the dialog. |
| Recognition over recall | Show photos, names and dates instead of codes: item tile in chat and booking headers, recent searches, Saved, category chips, prefilled last-used address. |
| Change blindness | Anything that changes off-focus must animate: cart/saved/unread counts, price totals, booking status, list items added or removed. |
| Fitts's law | 44px minimum targets on phones; primary action full-width at the bottom of sheets; destructive actions away from the primary. |
| Hick's law | Max ~5 visible choices per decision; one default selected (sort = Recommended). More go in a menu. |
| Doherty threshold | Respond within 400 ms: optimistic UI for save/heart/read, skeletons for loads > 300 ms, button loading state immediately on press. |
| Von Restorff | One coral (accent-fill) primary action per screen. Coral is not decoration. |
| Peak-end | Spend craft on the peaks and the ending: booking confirmed, PIN accepted, return complete, payout sent. Dispute and refund endings are calm and clear (what happens next + reference number), never celebratory. |
| Frequency of use | Frequent actions are one tap (Message, Save, Extend); rare ones live in the ⋯ menu (Report, Block). |

## 2. Motion principles

| Principle | Rule | Staff |
|---|---|---|
| Timing | Micro 120–200 ms, panels/sheets 250–350 ms, nothing over 500 ms except a peak moment. Exits faster than entries. | Max 200 ms |
| Easing | Springs (`snappy` for UI, `soft` for sheets/pages). No linear motion except progress bars. | `snappy` only |
| Origin awareness | Menus, popovers and dialogs grow from their trigger; bottom sheets rise from the bottom; toasts from their edge. | Yes |
| Staggering | Lists enter 30–40 ms apart, first 6 items only; never stagger on re-render or pagination. | None |
| Interruptible | Every animation can be reversed mid-way (springs, layout animations); never block input while animating. | Yes |
| Follow-through | Tiny overshoot allowed on success/like only (scale ≤ 1.15). | None |
| Exaggeration | Only on peak moments (see Peak-end). | None |
| Reduced motion | `prefers-reduced-motion`: no movement or scale; opacity fades ≤ 150 ms only. Confetti off. | Same |

Not used: squash and stretch, arcs, 3D tilt, gooey/blob effects, shimmer text, logo glints, deck flips,
parallax, particle effects outside the confetti peak, hold-to-confirm (accessibility; use a confirm dialog).

## 3. Patterns to use

| Pattern | Where |
|---|---|
| Pulse to confirm | Heart/save, add to booking, quick reply sent. One pulse, ~200 ms. |
| Number pop-in | Price total and fee lines when dates change, unread/saved badges. Old value slides out, new in. |
| Text state swap | Buttons keep their width: "Book" → "Booking…" → "Booked"; "Send code" → "Resend in 30 s". |
| Icon crossfade with blur | Heart empty ↔ filled, copy → check, play ↔ pause, menu ↔ close. |
| Success check | Booking confirmed, PIN accepted, report sent, payment saved. Draw the check once. |
| Error shake | Wrong PIN or code only: 3 shakes, 4px, 300 ms, plus the error text. Never on ordinary form errors. |
| Expand the same element | Map pin → preview card, booking row → booking detail, chat row → conversation (shared layoutId). |
| Skeleton → content | Search results, listing detail, inbox, receipts. Same layout as the content, crossfade in. |
| Empty-state transition | When the last item is removed (saved, blocked people, cart) the empty state fades in with its action. |
| Toast open/close | Slide from edge, stack max 3, auto-dismiss 4 s, pause on hover/focus. Already built in 14b. |
| Checkbox check | At-pickup checklist, filters, terms. Check draws in ~150 ms. |
| Progress indicator | Photo uploads (per photo), listing wizard steps, extension payment. Determinate when possible. |
| Confetti | Only: first listing live, first booking made. Once per user per event. Off with reduced motion. |
| Swipe actions (phones) | Optional on chat list and saved items; always also available in a visible menu. |

## 4. Button states

Every `Button` variant supports: default, hover, focus-visible (2px ring, offset), pressed (scale 0.96),
disabled (with a reason nearby, never a silent grey button), loading (spinner + text swap, width kept),
success (check, 1.5 s, then next state), error (text says what failed). Chips add **selected**; menu buttons
add **expanded** (chevron rotates); nav items add **current** (sliding pill). Destructive actions use the
outlined danger style and open a confirm dialog. Not used: dragged, hold, cooldown styles (except the
resend-code timer text).

## 5. Third-party UI kits

- Do not install UI kits or motion libraries (beUI, Arc UI, Bencho, BoardUI, Transitions.dev, EvilCharts, Magic UI, etc.).
  The stack is fixed: Radix + cva + `motion` + sonner + lucide + our tokens in `src/app/globals.css`.
- If one interaction is hard to build, you may adapt a single component's source (MIT-licensed only): copy it into
  `src/components/ui/`, restyle it with our tokens and `snappy`/`soft` presets, remove unused code, add reduced-motion
  handling, and note the source and licence in a comment at the top. No new runtime dependency without asking.
- Charts (staff portals, Phase 15): shadcn chart pattern on Recharts, styled with the admin palette. Check the
  Cloudflare bundle size before adding Recharts.

## 6. Checklist for review docs
- [ ] Every changed count/total/status animates (change blindness).
- [ ] One primary coral action per screen; targets ≥ 44px on phones.
- [ ] Loading state appears within 400 ms of any press.
- [ ] Dialogs grow from trigger (desktop) / sheet from bottom (phone).
- [ ] No new UI kit or dependency; adapted components credit their source.
- [ ] Reduced motion tested; no animation over 500 ms outside peak moments.
