# VeraFolio · 知隅 v0.5.0

Give the learner one place to read, answer, and revisit study materials. A fresh installation opens on a clean Home workbench where the learner can start a study space, import documents, open an exam question bank, try the built-in 408 sample chapter without configuring an API key, or ask a question directly.

[Home](Aesthetics/References/README.md#start) · [Reading](Aesthetics/References/README.md#reading) · [Review](Aesthetics/References/README.md#review) · [Recordings](Aesthetics/Interactions/README.md)

## Reference benchmarks

Follow three concrete visual and interaction references instead of generic generated layouts:

| Area | Reference | What to match |
| --- | --- | --- |
| App shell, sidebar, composer, and profile menu | Codex Desktop & Antigravity | Translucent desktop sidebar and top chrome framing an opaque `16px` rounded inset main canvas; text-only list rows without decorative icons; single-row capsule composer footer (attachment `+`, mode picker, model picker, web toggle, circular send button); avatar popover menu with profile, appearance, settings, and help. |
| Continuous reading, outline, and retrieval scope | DeepTutor (`37d9d98`) | Continuous multi-section document reading, clickable chapter outline, nearby scope switcher (current section, current document, selected study scope), anchored right-pane citations, and per-space vector database selection (`LocalSqliteVec`, `Qdrant`, `pgvector`). |
| Model providers, multi-account keys, and readiness | CC Switch (`v4.0.61`) | Provider preset cards, multiple saved accounts per endpoint, probe-before-activate without overwriting working credentials, and one-click setup/detection buttons on every row of the service readiness view. |

## Navigation, routes, and back behavior

Organize views as explicit URL routes rather than stuffing hidden sub-views into `history.state` on a single `/` route:

- `/` (Home workbench: pinned/recent spaces with due review counts, quick import, exam bank & 408 sample entry, and composer)
- `/chat/$chatId` (dedicated conversation view; pressing Back returns to `/`)
- `/spaces` and `/sources` (full space and source catalogs, always showing a clear **添加资料 / Add sources** action)
- `/space/$spaceId` (three-pane study workbench)
- `/space/$spaceId/doc/$docId` (cited source or media view)
- `/space/$spaceId/tools` (two-column secondary page of study tool cards) and `/space/$spaceId/tools/$tool` (summary, custom quiz, flashcards, mistake book & planner)
- Settings opens as a full-cover modal or dedicated route that completely hides underlying space toolbars and restores the exact caller scroll position, draft, and focus on close, `Esc`, or Back.

Enforce four navigation invariants:

1. **Always-clickable brand mark**: the top-left VeraFolio brand mark is an interactive link to `/` on every screen, including Home, Chat, Spaces, and Settings. Never render duplicate brand logos inside greeting headings or non-clickable banners.
2. **Single named parent back action**: each nested level shows one explicit labeled back button (`返回首页 / Back to home` in a space, `返回学习 / Back to study` in Study tools, `返回学习工具 / Back to tools` inside a specific tool). Never place two competing home/back links side by side, and never use `replace` across hierarchy levels.
3. **Browser and mobile Back parity**: mouse back, browser back, and Android system back step cleanly up the route hierarchy one level at a time. Leaving a space never auto-submits an in-progress quiz; drafts persist and resume on return.
4. **Locked outer viewport**: lock the outer application shell to `100dvh` (`overflow: clip`) so the top bar never scrolls off screen during long AI replies, input focus, or trackpad overscroll. Left, center, and right panes scroll independently to their final line with bottom safe padding.

## Icons, rounded geometry, and floating menus

1. **Zero-ambiguity icon rule**: every visible icon in the product is either the clickable VeraFolio brand mark or an interactive button/control. Do not place decorative icons in front of section headings (`h1`, `h2`, `h3`), greeting titles, or passive text rows. Represent non-interactive status with text-paired color pills rather than checkbox-like icons. When an action requires model or runtime setup, clicking it opens a clear setup prompt rather than silently failing on a disabled button.
2. **Global rounded geometry and elevation**:
   - Action buttons and badges use full pill ends (`--radius-pill: 9999px`). Square icon-only buttons are full circles (`9999px`) with at least `44px` hit targets. Interactive buttons carry a crisp subtle edge and lift shadow (`--control-lift`) so controls never look like flat text glued onto paper.
   - Single-line inputs and growing composers use a corner radius of one quarter of the shorter side, capped at `20px` for tall multiline editors (`11px` for a `44px` field).
   - Dialogs use `20px` corners, content cards and floating popovers use `16px` corners with a thin edge and light shadow, and nested blocks inside cards use `12px` corners.
3. **Custom rounded floating `Popover` and searchable `Combobox`**: do not use bare native `<select>` dropdowns or layout-shifting inline push-down bars. Render space switchers, scope menus, top search panels, mode/model pickers, and avatar menus as rounded `16px` floating popovers anchored right beside their trigger button, supporting inline keyword filtering, `Esc`, and outside-click dismissal.

## Surfaces, desktop vibrancy, and typography

[palette.css](web/src/palette.css) defines semantic tokens and [styles.css](web/src/styles.css) owns layout. Desktop Tauri builds enable native OS translucency via `window-vibrancy` (Windows 11 Mica/Acrylic and macOS Vibrancy) on sidebars and outer chrome when using translucent/glass themes, while Web and mobile floating surfaces and Glass sidebars use `backdrop-filter: blur(20px) saturate(160%)`. Keep the center reading surface and handwriting canvas 100% opaque across Cream, Snow, Glass, Light, and Dark so long passages and ink strokes maintain at least `4.5:1` contrast. Apply saved theme choices before first paint.

| Role | Token | Light | Dark |
| --- | --- | --- | --- |
| Canvas | `--bg-canvas` | `#FFFFFF` | `#262624` |
| Reading and input | `--bg-surface` | `#FFFFFF` | `#2D2D2A` |
| Sidebar | `--bg-sidebar` | `#F9F9F8` | `#20201E` |
| Hover | `--bg-hover` | `#F3F2EE` | `#373734` |
| Divider | `--border` | `#ECEBE6` | `#403F3B` |
| Text | `--ink-primary` | `#37352F` | `#FAF9F5` |
| Supporting text | `--ink-muted` | `#6B6965` | `#C2C0B6` |
| Action and focus | `--accent` | `#2563EB` | `#91B4FF` |
| Ready or verified | `--status-ok-fg` | `#106E62` | `#77CBB1` |
| Attention | `--status-warn-fg` | `#92400E` | `#E8BC78` |
| Error | `--status-err-fg` | `#B91C1C` | `#FF9C92` |

Use the local sans family for navigation and controls, serif for reading by default, and monospace for code, with tabular figures for counts and timers. Check [font notices](web/public/fonts/NOTICE.txt) before distributing font files.

## Reading, practice, and actions

At `1100px` and above, a `52px` top bar sits above three collapsible panes (`Ctrl+B` left `272px` Sources, flexible center Study canvas, `Ctrl+J` right `340px` Insights). Below `1100px`, **资料 / Sources**, **学习 / Study**, and **解析 / Insights** switch cleanly one pane at a time while preserving scroll and draft state.

- **Reading and handwriting**: reader display controls (`14px` to `24px`, serif/sans, `48ch` to `104ch`, paper tone) reflow cleanly without leaving blank gaps or shifting handwriting coordinates. Turning handwriting off immediately aborts any active stroke and blocks `pen`, `mouse`, and `touch` ink input while leaving text selection and scrolling active.
- **Honest quizzes and domain banks**: never generate character-frequency or prefix/suffix string-matching questions. Open exam spaces (such as 11408) directly on an answerable question from the local bank (supporting recursive nested directory and `.txt` / `q001.md` / `A-G` seven-choose-five formats), connect **直接测 / Quiz now** to the active question bank when no lecture document is required, and offer clear options to resume a draft, retake an earlier sheet, or build a fresh sheet from updated items. Close mode/outline/source leak paths while a formal quiz is unsubmitted.
- **Spaced review and mastery**: schedule wrong answers, uncertain correct answers (`B?`), and hint/answer-assisted answers into next-day review, surfacing due counts directly on Home and each space card. Only unassisted correct attempts on distinct verified variants advance independent mastery.
- **Streaming and 15-second undo**: keep composers editable while answers stream. Confirm destination sharing when saving or switching an external provider, and expose a clear toggle and preview for including the learner's study goal. Destructive data actions explain their exact blast radius and provide a **15-second** countdown undo bar (with immediate execute and automatic cancel on navigation).
- **Language independence**: keep interface language (`zh-CN` / `en-US`) independent of model reply language and preserve source document language.

## Review on a running build

Follow the [incremental testing policy](AGENTS.md#测试范围). Verify affected workflows on a running production build at `1440 x 900` and `360 x 800` in both light and dark modes, inspect actual screenshots for text clipping, icon ambiguity, rounded geometry, focus visibility, and back-button restoration, and record lasting visual trade-offs in [Decisions](Aesthetics/Decisions.md).
