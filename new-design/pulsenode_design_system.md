---
name: "PulseNode — Design System"
description: "Minimalist, dual-mode design system for personal server and task monitoring with precision cobalt accents and crisp tonal layering."
---

## Overview

PulseNode is a minimalist personal infrastructure and task monitoring dashboard built for developers, homelab operators, and solo engineers who want instant clarity on server health and background jobs without visual noise. The interface pairs generous whitespace and crisp typographic hierarchy with a seamless light and dark theme switcher so it feels equally calm in a sunlit studio or a late-night terminal session.

The design movement is **Minimalist Technical Utility**: restrained cobalt accents reserved for active states and live telemetry, neutral tonal surfaces that step outward without heavy chrome, and monospace tabular figures for every metric.

## Colors

The palette anchors on **Precision Cobalt** (`#1E56B0`) paired with cool slate-tinted neutrals. Light mode uses airy, paper-clean `#FAF9FF` and `#FFFFFF` surfaces; dark mode uses deep charcoal-slate `#111319` and `#191B21` surfaces (never pure `#000000`) to prevent text halation.

- **Primary:** Cobalt blue for active navigation, primary actions, and live telemetry highlights.
- **Secondary:** Muted slate-blue for supporting controls, filter pills, and secondary metadata.
- **Tertiary:** Warm amber-ochre reserved for warning thresholds and queued task states.
- **Error:** Crisp crimson for offline nodes, failed jobs, and critical alerts.
- **Status & Accent:** Mode-agnostic `accent`, `success`, and `warning` tokens for live indicators and sparkline strokes.

```yaml
colors:
  accent: "#3B82F6"
  light:
    success: "#09704F"
    warning: "#8C5905"
    primary: "#003E8E"
    on-primary: "#FFFFFF"
    primary-container: "#1E56B0"
    on-primary-container: "#BED0FF"
    secondary: "#4E5E82"
    on-secondary: "#FFFFFF"
    secondary-container: "#C4D4FE"
    on-secondary-container: "#4B5B7F"
    tertiary: "#6F2F00"
    on-tertiary: "#FFFFFF"
    tertiary-container: "#944100"
    on-tertiary-container: "#FFC4A5"
    error: "#BA1A1A"
    on-error: "#FFFFFF"
    error-container: "#FFDAD6"
    on-error-container: "#93000A"
    background: "#FAF9FF"
    on-background: "#191B21"
    surface: "#FAF9FF"
    surface-dim: "#D9D9E1"
    surface-bright: "#FAF9FF"
    surface-container-lowest: "#FFFFFF"
    surface-container-low: "#F3F3FB"
    surface-container: "#EDEDF5"
    surface-container-high: "#E7E7F0"
    surface-container-highest: "#E2E2EA"
    on-surface: "#191B21"
    surface-variant: "#DFE2F0"
    on-surface-variant: "#434752"
    outline: "#737783"
    outline-variant: "#C3C6D4"
    inverse-surface: "#2E3036"
    inverse-on-surface: "#F0F0F8"
    inverse-primary: "#AEC6FF"
    shadow: "#000000"
    scrim: "#000000"
  dark:
    success: "#34D399"
    warning: "#FBBF24"
    primary: "#AEC6FF"
    on-primary: "#002E6C"
    primary-container: "#1E56B0"
    on-primary-container: "#BED0FF"
    secondary: "#B6C6F0"
    on-secondary: "#1F3051"
    secondary-container: "#364669"
    on-secondary-container: "#A5B5DE"
    tertiary: "#FFB68E"
    on-tertiary: "#542200"
    tertiary-container: "#944100"
    on-tertiary-container: "#FFC4A5"
    error: "#FFB4AB"
    on-error: "#690005"
    error-container: "#93000A"
    on-error-container: "#FFDAD6"
    background: "#111319"
    on-background: "#E2E2EA"
    surface: "#111319"
    surface-dim: "#111319"
    surface-bright: "#37393F"
    surface-container-lowest: "#0C0E14"
    surface-container-low: "#191B21"
    surface-container: "#1D1F25"
    surface-container-high: "#282A30"
    surface-container-highest: "#33353B"
    on-surface: "#E2E2EA"
    surface-variant: "#434752"
    on-surface-variant: "#C3C6D4"
    outline: "#8D909D"
    outline-variant: "#434752"
    inverse-surface: "#E2E2EA"
    inverse-on-surface: "#2E3036"
    inverse-primary: "#255BB5"
    shadow: "#000000"
    scrim: "#000000"
```

## Typography

A three-role Google Fonts system balances geometric clarity with technical precision: **Red Hat Text** for headlines and section titles, **Instrument Sans** for UI labels and body copy, and **Source Code Pro** for CPU/memory readouts, IP addresses, timestamps, and task IDs. All numeric telemetry carries `tabular-nums` so live updates never jitter.

```yaml
typography:
  display-lg:
    fontFamily: "Red Hat Text"
    fontSize: 40px
    fontWeight: 700
    lineHeight: 44px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Red Hat Text"
    fontSize: 30px
    fontWeight: 700
    lineHeight: 36px
    letterSpacing: -0.25px
  headline-lg:
    fontFamily: "Red Hat Text"
    fontSize: 28px
    fontWeight: 600
    lineHeight: 34px
    letterSpacing: -0.25px
  headline-md:
    fontFamily: "Red Hat Text"
    fontSize: 22px
    fontWeight: 600
    lineHeight: 28px
    letterSpacing: -0.15px
  headline-sm:
    fontFamily: "Red Hat Text"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: 0px
  title-lg:
    fontFamily: "Instrument Sans"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: 0px
  title-md:
    fontFamily: "Instrument Sans"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: 0px
  title-sm:
    fontFamily: "Instrument Sans"
    fontSize: 14px
    fontWeight: 500
    lineHeight: 20px
    letterSpacing: 0px
  body-lg:
    fontFamily: "Instrument Sans"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 24px
    letterSpacing: 0px
  body-md:
    fontFamily: "Instrument Sans"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 21px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Instrument Sans"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 18px
    letterSpacing: 0.1px
  label-lg:
    fontFamily: "Instrument Sans"
    fontSize: 14px
    fontWeight: 500
    lineHeight: 20px
    letterSpacing: 0.1px
  label-md:
    fontFamily: "Instrument Sans"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.2px
  label-sm:
    fontFamily: "Instrument Sans"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 14px
    letterSpacing: 0.3px
  mono-lg:
    fontFamily: "Source Code Pro"
    fontSize: 20px
    fontWeight: 600
    lineHeight: 26px
    letterSpacing: -0.2px
  mono-md:
    fontFamily: "Source Code Pro"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 18px
    letterSpacing: 0px
  mono-sm:
    fontFamily: "Source Code Pro"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
    letterSpacing: 0px
```

## Layout & Spacing

The desktop layout (`1280px`+) uses a centered **Focused Bento** 12-column fluid grid (`max-width: 1360px`) with `24px` page margins and `16px`–`24px` gutters. On tablet (`768px`) and mobile (`< 640px`), multi-column bento rows collapse cleanly to single-column stacks. Spacing is anchored on an `8px` base unit with a `4px` micro-step.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 16px
  gutter-lg: 24px
  gutter-xl: 32px
  section: 48px
  page-margin: 24px
```

## Elevation & Depth

Hierarchy relies on **Hybrid Elevated** tonal layering paired with `1px` ghost borders (`outline-variant` at low opacity). Cards sit on `surface-container-lowest` in light mode and `surface-container-low` in dark mode against the base `surface` canvas. Active or selected cards (such as the currently inspected server node) receive a whisper-soft ambient shadow and a subtle primary border highlight; inactive cards remain flat. Glassmorphism and heavy drop shadows are avoided.

## Shapes

Clean `10px` card corners balance technical precision with approachability. Nested elements step down cleanly (`4px` for micro-tags and sparkline bars), while theme toggles and filter chips use `9999px` pill geometry.

```yaml
rounded:
  sm: 4px
  DEFAULT: 10px
  md: 10px
  lg: 14px
  xl: 20px
  full: 9999px
```

## Motion & Micro-interaction

Motion is crisp, immediate, and restrained. Button and toggle state changes complete in `100ms`, theme mode transitions smoothly over `200ms` across color properties only, and inspector panel updates ease in over `240ms`. Nothing loops decoratively, and `prefers-reduced-motion` is respected.

```yaml
motion:
  state-change:
    duration: 100ms
    delay: 0ms
    timingFunction: ease-out
  theme-switch:
    duration: 200ms
    delay: 0ms
    timingFunction: ease-in-out
  surface-enter:
    duration: 240ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 150ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

- **Tone of voice:** Calm, direct, and technical—like a well-instrumented CLI. No marketing buzzwords, no exclamation marks.
- **Capitalisation:** Sentence case for all headings, card titles, buttons, and table headers (`Active tasks`, `Restart service`).
- **Terminology:** Use `Node` for servers/hosts, `Task` for background jobs/cron/daemons, and `Load` / `Memory` / `Uptime` for telemetry.
- **Button labels:** Verb + noun (`Restart node`, `Run task`, `Inspect logs`).
- **Numbers & dates:** Use `tabular-nums` everywhere, ISO-style or compact `24h` timestamps (`14:32:08`), and explicit units (`42.8%`, `11.4 / 32 GB`, `18d 04h`).

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Table** → `@components/table.html` — `table-standard`, `table-interactive`, `table-selectable`
- **Toggle** → `@components/toggle.html` — `toggle-standard`, `toggle-label`, `toggle-description`
