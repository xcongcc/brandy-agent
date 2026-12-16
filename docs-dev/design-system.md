# Design system

[English](design-system.md) | [简体中文](design-system.zh.md)

This page is the implementation reference for brandy's visual language. [`styles.css`](../frontend/src/styles.css) is the source of truth for values; this page explains how to use them and how to extend them without drifting.

Read [UX and visual direction](ux.md) first for layout and interaction intent.

## Layers

1. **Raw layer**: palette blocks set `--canvas`, `--surface`, `--fg`, `--brand`, and the other base values. Only palettes define these.
2. **Semantic layer**: components use names such as `bg-surface`, `text-subtle`, `border-control`, and `bg-brand-soft`. Shadcn-compatible aliases (`background`, `foreground`, `primary`, `popover`, `muted`, `destructive`, and so on) map onto the same values.
3. **Utility layer**: typography, radius, shadows, containers, and motion are exposed as Tailwind tokens (`text-body`, `rounded-lg`, `shadow-dialog`, `max-w-chat`).

Do not use raw hex values, `text-[13px]`, or `bg-black/30` in components. If a value is missing, add a token instead of an arbitrary class.

## Palettes

Appearance is mode (System, Light, Dark) times palette. Each palette is tuned for both modes with `light-dark()`; the mode is applied by the `.dark` class and `color-scheme`.

| Palette | Canvas | Surface | Brand | Brand ink |
|---|---|---|---|---|
| Amber (default) | `#f7f6f3` / `#141413` | `#fbfaf8` / `#1b1a18` | `#b45309` / `#e88a4b` | `#94400a` / `#f2a973` |
| Graphite | `#f6f7f8` / `#101315` | `#fbfcfd` / `#171b1e` | `#2f6fbf` / `#6aa9ef` | `#1b5399` / `#9cc9f7` |
| Teal | `#f5f7f6` / `#0f1413` | `#fafcfb` / `#161c1a` | `#0f6f6a` / `#4fb8b0` | `#0a514d` / `#8bd6cf` |
| Ink | `#f7f7f7` / `#111111` | `#fcfcfc` / `#181818` | `#2a2a2a` / `#f0f0f0` | `#1a1a1a` / `#ffffff` |

Rules:

- Primary actions use `primary` (near-black in light, near-white in dark), not the brand color.
- Brand marks identity, active state, and the focus ring. `brand-ink` is the text-safe brand color.
- Success, warning, and danger are shared across palettes.
- The terminal stays dark in every palette through `--term-bg`, `--term-fg`, and `--term-selection`.

### Adding or changing a palette

1. Add a `[data-palette="id"]` block in `styles.css` with every token: canvas, surface 1–3, fg, subtle, faint, border, border-strong, control, brand, brand-ink, brand-soft, brand-fg, success, warning, danger.
2. Check contrast: body and 11–12 px labels at 4.5:1; icons and control boundaries at 3:1. Check both modes.
3. Add the id to `settings.Palette` and `Valid()` in `internal/settings/settings.go`, and to `PALETTES`/`Palette` in `frontend/src/lib/types.ts`. Do not edit `frontend/src/mygo.ts`; it is generated and keeps palette ids as `string`.
4. Add it to the palette list and Chinese names in `frontend/src/lib/i18n.ts`, and to the mock settings.
5. Add a preview entry to `PALETTES` in `components/settings/AppearanceSection.tsx`; the card renders the palette's own tokens through `data-palette`.
6. Run `bun run check:web`, `go test ./internal/settings/`, and add a migration test when the schema changes.

## Type

| Token | Size | Line height | Use |
|---|---|---|---|
| `text-nano` | 10 px | 1.4 | The compact context percentage badge only |
| `text-micro` | 11 px | 1.45 | Uppercase labels, metadata, counts, keycaps |
| `text-label` | 12 px | 1.45 | Buttons, form labels, dense rows |
| `text-body` | 13.5 px | 1.7 | Markdown, composer, transcript |
| `text-body-lg` | 14 px | 1.6 | Dialog titles, message wrappers |
| `text-title` | 16 px | 1.35 | Page or card titles |
| `text-heading` | 20 px | 1.25 | Section headings |
| `text-display` | 30 px | 1.15 | Empty-state headline |

The desktop body size is intentionally below the 16 px web baseline. Do not introduce smaller text: 10 px is the floor and is reserved for the compact context percentage badge; every other label uses 11 px or larger and still needs 4.5:1 contrast. Code uses `--code-font-size`, set by the code font size setting. Markdown tables use `text-label`.

`cn` learns these custom text sizes from `frontend/src/lib/cn-tables.ts`; run `bun run cn:build` after changing a `--text-*` token so size and color utilities keep merging correctly.

## Spacing, radius, shadows, motion

- Spacing follows the 4 px Tailwind scale. Common rhythm: 2, 6, 8, 12, 16, 24.
- Radius: `xs` 4, `sm` 6, `md` 8, `lg` 10, `xl` 12, `2xl` 16. Controls use `md`; cards and dialogs use `lg`/`xl`.
- Shadows: `shadow-popover`, `shadow-dialog`, `shadow-float`. Floating layers use one of these; nothing else.
- One scrim: `--scrim`, applied through `DialogOverlay` and the narrow-window sheet scrims.
- Motion: 120 ms fast, 160 ms base, 200 ms slow, ease-out. Respect `prefers-reduced-motion`. The streaming cursor is the only continuous animation apart from `pulse-soft` status dots.

## Components

| Component | Location | Notes |
|---|---|---|
| `Button` | `components/ui/button.tsx` | Variants: primary, secondary, outline, ghost, brand, destructive, quiet. Sizes: xs, sm, md, lg, icon, icon-xs, icon-sm, icon-lg. |
| `DialogSurface` / `DialogHeader` | `components/ui/dialog-shell.tsx` | Widths 440, 600, 720, 900. Shared border, header, close button, body and footer rhythm. |
| `DialogOverlay` | `components/ui/dialog-shell.tsx` | The only scrim implementation. |
| `Field`, `TextInput`, `Textarea` | `components/ui/field.tsx` | Linked label via `htmlFor`, 3:1 control border, brand focus. `StackedField` (label text above the control) and `InlineField` (label text before it) wrap a control in one `<label>` for the compact settings forms; every control in `components/settings/` and `components/pi-config/` is labelled by one of these or `CheckboxField`, never a native `<label>`. Every text field in a dialog uses them; dense dialogs pass `text-label`. Search rows in a dialog or panel header pass `border-0 bg-transparent px-1.5 focus-visible:-outline-offset-2`: the global focus ring stays and is drawn inside the row, so the dialog edge does not clip it. `dialog-inputs.test.ts` parses every component and rejects a native text-like `<input>` or `<textarea>` outside `field.tsx` and the composer; file, hidden, and range inputs are allowed. |
| `Select` | `components/ui/select.tsx` | Base UI single select. Do not use native `<select>`. |
| `Combobox` | `components/ui/combobox.tsx` | Base UI searchable single select. Supports a side rail in the popup. |
| `Autocomplete` | `components/ui/autocomplete.tsx` | Base UI free-text field with a suggestion list (a free-text combobox); the value is any string. Shares the `Combobox` input and popup styles. |
| `Checkbox` | `components/ui/checkbox.tsx` | Base UI checkbox. Do not use native `type="checkbox"`. |
| `Tooltip` | `components/ui/tooltip.tsx` | Base UI tooltip with the shared delay and popup surface. Do not use native `title=`. |
| `Popover` | `components/ui/popover.tsx` | Base UI popover for interactive panels; positions from the trigger and shares the popover surface. |
| `SectionLabel` | `components/ui/section-label.tsx` | 11 px uppercase grouping label. |
| `Kbd` | `components/ui/kbd.tsx` | Keycap with consistent border and size. |
| `StatusPill` | `components/ui/status-pill.tsx` | Tones: neutral, ready, brand, success, warning, danger, faint. |
| `Message`, `Bubble`, `Marker`, `Trace` | `components/ui/` | Transcript primitives. |
| `Toast` | `components/ui/toast.tsx` | Uses popover surface and the popover shadow. |

Do not use native browser UI: `title=` tooltips, native `<select>`, checkboxes, and `<datalist>` suggestion lists, or `window.confirm`/`alert`/`prompt`. Use the Base UI wrapper in `components/ui/` instead. `dialog-inputs.test.ts` enforces these. Native `<select>`, `<option>`, checkboxes, radios, and `<datalist>` are matched by tag. `title` and the dialog calls use the TypeScript checker: a `title` that React passes to an HTML element (directly or through a primitive such as Button or TooltipTrigger) fails, while a component's own `title` prop, such as FormSection's heading, passes; a call fails when it resolves to the engine's `alert`, `confirm`, or `prompt`.

Product-specific surfaces (tool cards, diff, approval dock, extension rail, changes panel, composer) use the same tokens but keep their own layout.

## Accessibility rules

- Body and label text: 4.5:1 on its actual background, including tinted pills and active rows.
- Large text, icons, and control boundaries: 3:1.
- Never rely on color alone; pair dots and tints with text.
- Every control has an accessible name. Inputs use `htmlFor` or `aria-label`. A placeholder is an example value, not the label. A search field may use its prompt as both its label and its placeholder.
- Single-choice buttons expose `aria-pressed`. A list that marks its current item uses `aria-current`, and switchable panels use tabs (`ui/tabs.tsx`).
- Global focus: 2 px `--focus-ring` outline with a 2 px offset. Do not remove it.
- Focusable controls do not add `outline-none` or `outline-hidden`. In Tailwind v4 they set `outline-style: none`, and `focus-visible:outline-2` does not restore it ([P-075](pitfalls.md)). Use them only where focus shows another way: popup items with `data-highlighted`, or inputs whose border or container shows focus. Text controls and the select trigger tighten the offset with `focus-visible:outline-offset-1`.
- No component draws its own focus indicator with `focus-visible:ring-*`, or a translucent `focus:`/`focus-within:` ring such as `focus-within:ring-ring/50`; a container whose control has focus relies on that control's ring. A 50% `ring-ring/50` measured 2.0–3.0:1 against canvas and surfaces in seven of the eight palette and mode combinations, below the 3:1 floor; the global ring measures 4.3:1 or more everywhere. `focus-ring.test.ts` rejects a class string that removes the outline, including behind a variant such as `[button,a]:`, and adds a `focus-visible:outline-*` or `focus-visible:ring-*`, and any `focus:`, `focus-within:`, or `focus-visible:` ring with an alpha (`ring-*/NN`).
- The toast viewport (`components/ui/toast.tsx`, `tabIndex=-1`) keeps `outline-none`. F6 moves focus there only on the way to the toasts: the stack expands to show it, and Tab moves on to a toast, which shows the global ring. A ring around the fixed strip would mark nothing.
- An element is a Tab stop when it is a control, or when a tooltip holds information it does not show (the Auto-approved badge, extension status pills). Decorative or fully visible text is not.
- Prefer real text over icon-only controls; icon-only buttons need `aria-label` and a shared tooltip.

## Responsive behavior

- Panel docking follows the App root's width in zoomed CSS px and the panel widths, exposed as `data-layout-stage` (`lib/panel-layout.ts`, `lib/panel-widths.ts`). At or below the sidebar width + 620 px (900 px by default) the sidebar becomes an overlay with a scrim; selecting a project, session, or Settings closes it. At or below both widths + 460 px (1100 px by default) the right panel becomes a sheet with a scrim, except when the user explicitly closes the sidebar and the root is still wider than the sidebar's switch and than the right panel's width + 460 px: the effective layout stage is 0 and the right panel docks. The measured stage still governs sidebar transitions. Both overlays are positioned against the App root and sized in `%`, not `vw`.
- Dialogs use `calc(100% - 48px)` widths so they remain inside the window at any interface scale.
- Gaps use the `--gap-*` steps in `styles.css`, which are CSS px on the 4 px scale; Tailwind's `gap-*`, `gap-x-*`, and `gap-y-*` utilities read them before falling back to the rem-based `--spacing`. WKWebView zooms widths, paddings, and margins in rem, but not rem gaps, so a rem gap between two controls stayed 6 or 8 screen px while the controls grew from 22 to 44 px ([P-076](pitfalls.md), #41). Add a step there before using a new gap utility, and do not write a gap in rem; a test in `use-width-stage.test.ts` rejects both.
- Size-dependent layout inside the zoomed UI reads the element's own `clientWidth` through `useWidthStage` (`lib/use-width-stage.ts`): panel docking, the top bar, the composer toolbar, and the starter and pi configuration grids. The interface size zooms the page; media queries ignore that zoom, and WebKit container queries evaluate the unzoomed width ([P-076](pitfalls.md)). Do not use viewport breakpoints, Tailwind responsive or container variants, or `matchMedia` widths; a test in `use-width-stage.test.ts` rejects them. `pointer-fine:` and `prefers-*` queries describe the device, not its size, and are allowed.
- Heights that depend on the window read an element's `clientHeight` instead of viewport units. The transcript scroller publishes its visible height as `--transcript-height` (`lib/transcript-viewport.ts`, written only when it changes and remeasured on an interface size change); the expanded tool output uses `max(12rem, 70%)` of it. The same test rejects viewport units (`vh`, `vw`, `dvh`, …) and Tailwind's `h-screen`/`*-dvh` sizes.

## Verification

- `bun run check:web`: format, lint, typecheck.
- `go test ./internal/settings/ ./internal/app/`: palette persistence and migration.
- Visual checks: every palette in both modes, 11 px labels, focus rings, narrow-window overlays. See [Testing](testing.md).

## Related

- [UX and visual direction](ux.md)
- [Feature implementation](features.md)
- [Testing](testing.md)
