# User UI/UX Preferences & Project Constraints

1. **Upgrade-Safe Patch Only**:
   - Edit only `patches/` files (`patches/monitor-ui-agy.css`, `patches/monitor-ui-ext.js`, `patches/run_models.py`, `patches/history_page.py`, `patches/logo.svg`) and apply/verify via `python3 apply_patch.py apply && python3 apply_patch.py verify`. Never hand-edit installed plugin files directly.
2. **Compact Tier-1 Capsule Language (`23px` / `999px`)**:
   - Auxiliary, back/return (`#agy-glance-back`), inline CTA (`#agy-glance-action`), history/filter (`.agy-history-btn`), and expand (`#mt-expand-btn`) controls MUST be compact `999px` capsules (`height: 23px–24px`, `font: 500 11.5px/1 var(--sans)`, `12px` icons).
   - Never use `30px–32px` tall `border-radius: 8px` rectangular hover/focus blocks on auxiliary actions; hover fills, subtle shadows (`0 1px 2px`), and `:focus-visible` rings must tightly hug the `23px–24px` `999px` capsule height.
3. **Pure Icon Buttons Must Always Have Circular Hover / Click Shadows (`1:1` + `999px`)**:
   - Every icon-only button (`#route-fast .speed-reset`, `[data-reset-speed]`, `.icon-btn`, `#agy-glance-toggle`, `#more-btn`, `#refresh-btn`, `.conversation-more`, `.quota-close`, `#iw-close`, `.language-close`, `.choice-later`) MUST maintain `width === height` (`aspect-ratio: 1`) and `border-radius: 999px` across ALL responsive breakpoints so hover and press highlights are always perfect circles (never `8px` rounded squares or `20×26px` ovals).
4. **Toolbar Mode/Expand Buttons**:
   - Keep top-right view-switch / expand controls as clean `28x28px` borderless circular `.icon-btn` glyphs rather than text pills.
