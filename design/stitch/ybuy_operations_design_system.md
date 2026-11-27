---
name: "YBuy Operations & Platform Control"
description: "Enterprise SaaS operations design system for YBuy Admin and Super Admin applications, using cool slate surfaces, cobalt navy for daily operations, and elevated indigo for platform-wide governance."
---

## Overview

YBuy Operations & Platform Control is a mature, desktop-first fintech and marketplace administration system built for clarity, auditability, and operational speed. It is intentionally distinct from the consumer-facing YBuy rental marketplace: neutral cool-slate canvases replace warm consumer tones, restrained semantic badges communicate risk and financial state without visual noise, and dense tabular data stays scannable at a glance.

- **Admin Experience:** Anchored in deep cobalt navy (`primary`) for day-to-day moderation, bookings, disputes, payouts, and support queues.
- **Super Admin Experience:** Anchored in elevated indigo (`secondary`) with a distinct governance rail and configuration banners so platform-wide policy changes are never confused with routine operations.

## Colors

The palette uses **Cobalt Navy** (`#002C55`) for Admin operations, **Elevated Indigo** (`#4E45D5`) for Super Admin governance, and crisp **Cool Slate** neutrals (`#F8F9FF` canvas, `#FFFFFF` cards) for zero-glare data readability. Semantic status colors (`success`, `warning`, `error`) are strictly reserved for status pills, risk indicators, and financial reconciliation states.

```yaml
colors:
  primary: "#002C55"
  on-primary: "#FFFFFF"
  primary-container: "#D4E3FF"
  on-primary-container: "#001C39"
  secondary: "#4E45D5"
  on-secondary: "#FFFFFF"
  secondary-container: "#E3DFFF"
  on-secondary-container: "#100069"
  tertiary: "#422500"
  on-tertiary: "#FFFFFF"
  tertiary-container: "#FFDCBC"
  on-tertiary-container: "#2C1700"
  success: "#146C43"
  on-success: "#FFFFFF"
  success-container: "#D1FADF"
  on-success-container: "#052E16"
  warning: "#92400E"
  on-warning: "#FFFFFF"
  warning-container: "#FEF3C7"
  on-warning-container: "#451A03"
  error: "#BA1A1A"
  on-error: "#FFFFFF"
  error-container: "#FFDAD6"
  on-error-container: "#410002"
  background: "#F8F9FF"
  on-background: "#0B1C30"
  surface: "#F8F9FF"
  surface-dim: "#DCE9FF"
  surface-bright: "#FFFFFF"
  surface-container-lowest: "#FFFFFF"
  surface-container-low: "#EFF4FF"
  surface-container: "#E5EEFF"
  surface-container-high: "#DCE9FF"
  surface-container-highest: "#D3E4FE"
  on-surface: "#0B1C30"
  surface-variant: "#DFE2EC"
  on-surface-variant: "#43474F"
  outline: "#737780"
  outline-variant: "#C3C6D0"
  inverse-surface: "#0B1C30"
  inverse-on-surface: "#EAF1FF"
  inverse-primary: "#A5C9FD"
```

## Typography

**Red Hat Text** provides crisp geometric structure for page titles, KPIs, and section headers. **Instrument Sans** handles dense table cells, filter controls, and body copy with high x-height legibility. **Spline Sans Mono** renders transaction IDs, user IDs, policy versions, and tabular financial figures.

```yaml
typography:
  display-lg:
    fontFamily: "Red Hat Text"
    fontSize: 36px
    fontWeight: 700
    lineHeight: 44px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Red Hat Text"
    fontSize: 28px
    fontWeight: 700
    lineHeight: 36px
    letterSpacing: -0.25px
  headline-lg:
    fontFamily: "Red Hat Text"
    fontSize: 28px
    fontWeight: 700
    lineHeight: 36px
    letterSpacing: -0.25px
  headline-md:
    fontFamily: "Red Hat Text"
    fontSize: 22px
    fontWeight: 600
    lineHeight: 28px
    letterSpacing: -0.15px
  title-lg:
    fontFamily: "Red Hat Text"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: 0px
  title-md:
    fontFamily: "Red Hat Text"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: 0px
  body-lg:
    fontFamily: "Instrument Sans"
    fontSize: 15px
    fontWeight: 400
    lineHeight: 22px
    letterSpacing: 0px
  body-md:
    fontFamily: "Instrument Sans"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Instrument Sans"
    fontSize: 13px
    fontWeight: 600
    lineHeight: 18px
    letterSpacing: 0.1px
  label-md:
    fontFamily: "Instrument Sans"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 16px
    letterSpacing: 0.2px
  label-sm:
    fontFamily: "Instrument Sans"
    fontSize: 11px
    fontWeight: 600
    lineHeight: 14px
    letterSpacing: 0.25px
  mono-md:
    fontFamily: "Spline Sans Mono"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0px
```

## Layout & Spacing

The application uses a **Persistent Collapsible Sidebar + Fluid Workspace Grid** (`248px` expanded sidebar on desktop, collapsible to `72px` icon rail, and slide-over drawer on tablet/mobile). A strict `4px` / `8px` spacing grid governs table cell density, card padding, and form controls.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 16px
  gutter-lg: 24px
  gutter-xl: 32px
  section: 32px
  page-margin: 24px
```

## Elevation & Depth

Hierarchy relies on **tonal surface layering** and **1px hairline borders** (`border-outline-variant`) rather than heavy drop shadows. Elevated white cards (`surface-container-lowest`) sit cleanly on the cool-slate workspace (`surface`), while drawers and confirmation modals use crisp borders and subtle scrim overlays.

## Shapes

Controlled, enterprise-grade radii keep tables, inputs, and action buttons sharp and structured, while status pills use full pill radii for instant visual scanning.

```yaml
rounded:
  sm: 4px
  DEFAULT: 8px
  md: 10px
  lg: 12px
  xl: 16px
  full: 9999px
```

## Motion & Micro-interaction

Interactions are crisp and immediate. Hover and focus transitions resolve in `100ms`, while detail drawers and confirmation modals enter cleanly in `200ms`. Decorative loops, confetti, and heavy animations are intentionally excluded from administrative workflows.

```yaml
motion:
  state-change:
    duration: 100ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 200ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 150ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

- **Tone:** Precise, neutral, and auditable. Never use casual consumer phrasing or exclamation marks.
- **Terminology:** Always distinguish **Captured Revenue** from **Security Holds / Authorizations**; use **Bidding / Auctions** consistently with policy snapshots; label sample operational metrics clearly as **Demo Data** where appropriate.
- **Actions:** Name every button after its exact operational outcome (`Approve Listing`, `Suspend Account`, `Publish Policy v2.4`, `Export Audit CSV`).
- **Financial & Risk Clarity:** Pair every status color with a clear text label and icon. Require a documented reason and confirmation step for every destructive or policy-altering action.

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Table** → `@components/table.html` — `table-standard`, `table-interactive`, `table-selectable`
- **Tabs** → `@components/tabs.html` — `tabs-horizontal`, `tabs-with-icon`

## Do's and Don'ts

- **Do:** Keep Admin (`primary`) and Super Admin (`secondary`) visually distinct via top-bar role indicators, sidebar accents, and governance banners.
- **Do:** Use `tabular-nums` and `font-mono` for IDs, timestamps, percentages, and currency columns.
- **Don't:** Reuse the consumer YBuy forest-green/warm-cream palette or consumer listing card layouts.
- **Don't:** Use heavy shadows, gradients, or `backdrop-blur` glassmorphism on tables or modals.
