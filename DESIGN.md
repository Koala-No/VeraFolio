# VeraFolio · 知隅 v0.5.0

Give the learner one place to read, answer and revisit a source. A fresh installation opens with an empty conversation and a way to create a space. The first page, question and review come from the learner’s own activity.

[Home](Aesthetics/References/README.md#start) · [Reading](Aesthetics/References/README.md#reading) · [Review](Aesthetics/References/README.md#review) · [Recordings](Aesthetics/Interactions/README.md)

The product takes layout cues from the reading and conversation views of DeepTutor at `37d9d98`. The [design notebook](Aesthetics/README.md) records observations, examples and their limits for reuse in other products.

## Paper, navigation and text

Use semicircular ends on action buttons and circles on square icon buttons. Input corners have a radius of one quarter of the shorter side. A 44 px field uses 11 px, and the radius follows the size of a growing composer. Cards use 16 px corners with a thin edge and a light shadow. Keep long reading entries and multi-line choices in the card shape so their first and last lines stay legible.

[palette.css](web/src/palette.css) defines the colors for the workbench, theme previews and isolated diagrams. [styles.css](web/src/styles.css) owns the layout. Keep the reading and ink surfaces opaque. Cream uses warm paper, Snow uses white sidebars, Glass allows translucency on the side panes and Dark uses graphite. System follows the device. Apply a saved choice before the first paint.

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

Use text alongside status colors. Separate groups with space or a single divider. Reserve 8px corners for controls and up to 12px for grouped content. Give interactive targets at least 44px on both axes. Keep focus visible and respect reduced motion and safe areas.

Use the local sans family for navigation and controls, serif for reading by default and monospace for code. Keep tabular figures for counts and timers. Check the [font notices](web/public/fonts/NOTICE.txt) before distributing font files. Other products can use the proportions with their own licensed fonts.

## Reading and practice

At 1100px and above, a 52px toolbar sits above three panes. Use Ctrl+B and Ctrl+J to collapse or restore the side panes. Below 1100px, the space row includes **更多学习操作 / More study actions** for mode, scope and sprint controls. Opening it pushes the three pane selectors down. **Sources**, **Study** and **Insights** show one pane at a time. On a phone, the Chinese labels are 资料、学习、解析.

| Area | What belongs here |
| --- | --- |
| Sources, 272px | Import, search, link, choose a file, open a chapter or start a study activity. Keep document details collapsed until requested. Wrap long titles and move status text to a separate line. Leave the only profile and settings entry in the left footer. |
| Study, remaining width | Keep the heading, reading settings and pen together. Put the passage, citations, exercises and page controls in reading order. Place the scratchpad next to its question. Keep suggested revisions below the original paragraph until the learner decides. |
| Insights, 340px | **AI 解析与图解 / AI Insights** holds the explanation and source. **掌握进度 / Mastery** shows the history behind a level. **记忆与同步 / Memory & Sync** lets learners inspect memory and sharing. |
| Quiz | Hide passages and teaching diagrams during the attempt. Desktop shows progress on the left and the answer sheet on the right. With the right pane closed, move the sheet into the study column. After submission, focus the summary. Each review link leads to the relevant question. |

Use the actual content width for [reader controls](web/src/reader.css). The default reading text is 17px, or 16px below a 600px pane width. Learners can choose 14 to 24px, serif or sans, a 48 to 104ch measure and paper color. The control group fits a single row in a pane at least 700px wide. Let long headings wrap without pushing actions off screen. Keep the selected passage visible when positioning its actions. Below a 768px viewport, the selection drawer can be dismissed by dragging downward.

## Secondary pages

When a set of infrequent actions crowds out the current task, give the set one named entry. Put the choices on a [secondary page](Aesthetics/References/README.md#tools) with a short description on each card. Use two columns in a wide study pane and one in a narrow pane. Preserve drafts, scroll position and keyboard focus when returning.

In Sources the chapter list scrolls separately. **学习工具 / Study tools** sits above Settings and opens the summary, quiz, flashcards and planning cards as available. Leave frequent actions in reach. A due review still starts from the study pane.

## Actions and consequences

- When a model is involved, show the content and recipients before sending. Keep an unsent follow-up editable while the current answer streams. Alt+Up and Alt+Down move between questions, even when the navigation ticks no longer fit.
- Put review counts and **Start review** together. Keep the distinctions between a correct retry, a paused review and independent mastery visible. A task keeps keyboard focus when it changes columns. Show the original column before restoring an archived task.
- Keep the interface language and output language independent. Preserve the original language of study materials. Settings search uses Enter to open a match and Escape to clear the query or close the view. Keep destructive actions in data management.

## Review on a running build

Follow the [incremental testing policy](AGENTS.md#测试范围). Choose one affected workflow. Check 1440 × 900 and 360 × 800 only when the two layouts differ. The [study tools exercise](web/tests/production-products.spec.ts) covers long outlines and tool navigation. The [public-document exercise](web/tests/production-v03.spec.ts) checks both languages, reading surfaces, review, keyboard navigation, touch and planning. The [materials exercise](web/tests/production-materials.spec.ts) checks import and search in both light and dark. The [offline exercise](web/tests/production-offline.spec.ts) covers reloading a draft without a connection.

When a layout changes, compare the same document at the same size. Look for [lost words](Aesthetics/Anti-patterns/README.md), an off-screen action, a lost focus target or a jump in reading position. Save the result with its source and date in [Decisions](Aesthetics/Decisions.md).
