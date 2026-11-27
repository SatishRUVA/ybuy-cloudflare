---
name: "YBuy Marketplace Design System"
description: "Warm, trustworthy, editorial-minimal peer-to-peer rental marketplace design system anchored by deep forest green and warm off-white surfaces."
---

## Overview

YBuy is a peer-to-peer neighborhood rental marketplace connecting guests, renters, and local owners. The design system balances editorial warmth with transactional clarity: generous warm off-white breathing room (`#FAF8F4`), crisp white imagery-first cards (`#FFFFFF`), and an authoritative deep forest green primary (`#0F5A43`) that signals trust, sustainability, and calm competence.

The interface avoids cluttered marketplace tropes—no noisy badges, no rainbow tags, no hidden fees. Every pricing breakdown is transparent, tabular, and structured identically from listing detail to checkout. Selected states never rely on color alone: they pair soft sage tint (`#E3F1EA`) with a 2px forest green border and a check icon.

## Colors

The palette pairs a warm off-white canvas with crisp white cards and a deep forest green primary. Warm amber is reserved strictly for refundable security deposit notices, and red is reserved strictly for validation or system errors.

- **Primary (`#0F5A43`):** Primary actions, active tabs, selected borders, and brand mark.
- **Background & Surface (`#FAF8F4`):** Warm off-white page canvas that softens photography and reduces glare.
- **Card Surface (`#FFFFFF`):** Crisp white elevated cards (`surface-container-lowest`) for listings, booking summaries, and forms.
- **Selected Tint (`#E3F1EA`):** Soft sage container (`secondary-container`) paired with a check icon and thicker border for selected options.
- **Deposit Notice (`#B76A1E`):** Warm amber accent for refundable security hold callouts, never included in the due-today total.
- **Error (`#BA1A1A`):** Reserved exclusively for form errors, failed states, and destructive alerts.

```yaml
colors:
  primary: "#0F5A43"
  on-primary: "#FFFFFF"
  primary-container: "#003828"
  on-primary-container: "#E3F1EA"
  secondary: "#256A52"
  on-secondary: "#FFFFFF"
  secondary-container: "#E3F1EA"
  on-secondary-container: "#0F5A43"
  background: "#FAF8F4"
  on-background: "#14201B"
  surface: "#FAF8F4"
  on-surface: "#14201B"
  surface-container-lowest: "#FFFFFF"
  surface-container-low: "#F3F1EC"
  surface-container: "#E3F1EA"
  surface-container-high: "#EAE7E0"
  surface-container-highest: "#DCE2DD"
  on-surface-variant: "#5B6A62"
  outline: "#5B6A62"
  outline-variant: "#DCE2DD"
  warning: "#B76A1E"
  on-warning: "#131313"
  warning-container: "#FDF3E7"
  on-warning-container: "#7A430D"
  error: "#BA1A1A"
  on-error: "#FFFFFF"
  error-container: "#FFDAD6"
  on-error-container: "#93000A"
  success: "#0F5A43"
  on-success: "#FFFFFF"
  success-container: "#E3F1EA"
  on-success-container: "#0F5A43"
```

## Typography

**Inter** is used across all display, heading, body, and numeric roles. Headings are confident and tightly tracked; body copy sits at a comfortable 16px with 1.5 line height; all prices, countdowns, and metrics use `tabular-nums` (`font-feature: "tnum"`).

```yaml
typography:
  display-lg:
    fontFamily: "Inter"
    fontSize: 44px
    fontWeight: 700
    lineHeight: 50px
    letterSpacing: -0.025em
  display-lg-mobile:
    fontFamily: "Inter"
    fontSize: 30px
    fontWeight: 700
    lineHeight: 36px
    letterSpacing: -0.02em
  headline-lg:
    fontFamily: "Inter"
    fontSize: 28px
    fontWeight: 700
    lineHeight: 34px
    letterSpacing: -0.02em
  headline-md:
    fontFamily: "Inter"
    fontSize: 22px
    fontWeight: 600
    lineHeight: 28px
    letterSpacing: -0.015em
  title-lg:
    fontFamily: "Inter"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: -0.01em
  title-md:
    fontFamily: "Inter"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: -0.005em
  body-lg:
    fontFamily: "Inter"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 24px
    letterSpacing: 0em
  body-md:
    fontFamily: "Inter"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0em
  label-lg:
    fontFamily: "Inter"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: 0em
  label-md:
    fontFamily: "Inter"
    fontSize: 13px
    fontWeight: 600
    lineHeight: 18px
    letterSpacing: 0.01em
  label-sm:
    fontFamily: "Inter"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.01em
  price-lg:
    fontFamily: "Inter"
    fontSize: 22px
    fontWeight: 700
    lineHeight: 28px
    letterSpacing: -0.015em
    fontFeature: "tnum"
  price-md:
    fontFamily: "Inter"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: 0em
    fontFeature: "tnum"
```

## Layout & Spacing

YBuy is **mobile-first (390px)** with matching **desktop layouts (1280px max container)**. Mobile screens use 16px horizontal page margins, single-column or 2-column compact grids, and a sticky bottom action bar for primary transactions. Desktop layouts expand into 12-column fluid grids with sticky right-hand summary rails (booking detail, checkout, bidding). All interactive tap targets meet a 44px minimum height (`min-h-[44px]`), and primary buttons sit at 52–56px (`h-[52px]` or `h-14`).

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 12px
  gutter-lg: 16px
  gutter-xl: 24px
  section: 32px
  page-margin: 16px
  page-margin-desktop: 32px
```

## Elevation & Depth

Hierarchy relies on tonal contrast between the warm off-white canvas (`#FAF8F4`) and crisp white cards (`#FFFFFF`), reinforced by subtle hairline borders (`outline-variant` `#DCE2DD`) and whisper-soft ambient shadows (`0 2px 10px rgba(20, 32, 27, 0.04)`). Sticky bottom bars and floating sheets use a clean upward shadow (`0 -4px 20px rgba(20, 32, 27, 0.08)`).

## Shapes

Cards and containers use generous 16px–20px rounded corners (`rounded-lg` 16px, `rounded-xl` 20px) for an approachable, tactile feel. Inputs, selects, and buttons use a crisp 12px radius (`rounded-md` 12px), while filter chips and status pills use full pill rounding (`rounded-full`).

```yaml
rounded:
  sm: 8px
  DEFAULT: 12px
  md: 12px
  lg: 16px
  xl: 20px
  full: 9999px
```

## Motion & Micro-interaction

Interactions feel grounded and immediate: button presses and selection states transition in 120ms, while bottom sheets and tab panels enter in 220ms with an ease-out deceleration curve. Nothing bounces or loops decoratively; countdown timers update cleanly in place using tabular numerals.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 220ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 150ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

YBuy speaks like a helpful, reliable neighbor: clear, warm, and transparent.

- **Capitalisation:** Sentence case for headings, labels, and buttons ("Book instantly", "Continue to payment", "Become an owner").
- **Pricing transparency:** Always show the exact breakdown: `Rental · X units · Y day(s)` with `$Z.ZZ per unit per day` beneath, optional `Multi-day discount −$X`, `Service fee`, optional `Protection`, `Delivery`, `Installation`, `Estimated tax`, and one `Due today` total. The refundable security hold is always displayed separately in an amber callout (`Refundable hold $15.00 · not charged today`) and never added to the total.
- **Accessibility:** Selected cards and chips always show both the soft sage tint (`#E3F1EA`), a 2px `#0F5A43` border, and a check icon. Every input has a visible label.

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Input Field** → `@components/input-field.html` — `input-field-text`, `input-field-icon`
- **Tabs** → `@components/tabs.html` — `tabs-horizontal`, `tabs-with-icon`
