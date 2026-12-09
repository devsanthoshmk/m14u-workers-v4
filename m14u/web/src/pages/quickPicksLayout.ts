/**
 * Pure presentation layout helper for Home Quick picks.
 * Adapts between a compact non-overflowing grid for sparse/filtered results
 * and the 3-row horizontal shelf when tracks exceed visible grid capacity
 * or on narrow/mobile viewports where horizontal shelving is intentional.
 */

export type QuickPicksLayoutMode = 'empty' | 'grid' | 'shelf';

export interface QuickPicksLayout {
    mode: QuickPicksLayoutMode;
    columns: number;
    maxGridWidth: number | undefined;
}

export interface ShelfScrollState {
    hasOverflow: boolean;
    canPrev: boolean;
    canNext: boolean;
}

export const QUICK_PICKS_GAP = 16;
export const QUICK_PICKS_MIN_DESKTOP_COL_WIDTH = 320;
export const QUICK_PICKS_TWO_COL_MIN_WIDTH = QUICK_PICKS_MIN_DESKTOP_COL_WIDTH * 2 + QUICK_PICKS_GAP; // 656
export const QUICK_PICKS_MAX_DESKTOP_COLS = 4;
export const QUICK_PICKS_MAX_SINGLE_COL_WIDTH = 440;
export const QUICK_PICKS_MAX_COL_WIDTH = 460;

function maxWidthForColumns(columns: number, maxColWidth: number): number {
    return columns * maxColWidth + Math.max(0, columns - 1) * QUICK_PICKS_GAP;
}

/**
 * Computes the Quick picks layout mode and column count for a given track count
 * and measured inner section width (`containerWidth`).
 */
export function getQuickPicksLayout(trackCount: number, containerWidth: number): QuickPicksLayout {
    if (trackCount <= 0) {
        return { mode: 'empty', columns: 1, maxGridWidth: undefined };
    }

    // SSR / initial render fallback prior to ResizeObserver measurement:
    // keep columns uncramped at every viewport (320px..1920px, panel open/closed)
    if (containerWidth <= 0) {
        if (trackCount <= 3) {
            return { mode: 'grid', columns: 1, maxGridWidth: QUICK_PICKS_MAX_SINGLE_COL_WIDTH };
        }
        return { mode: 'shelf', columns: 1, maxGridWidth: undefined };
    }

    // Narrow viewports (mobile < 656px, and 1024px with docked right panel open ~408px)
    if (containerWidth < QUICK_PICKS_TWO_COL_MIN_WIDTH) {
        if (trackCount === 1) {
            return {
                mode: 'grid',
                columns: 1,
                maxGridWidth: containerWidth >= 580 ? QUICK_PICKS_MAX_SINGLE_COL_WIDTH : undefined,
            };
        }
        if (trackCount <= 3) {
            return {
                mode: 'grid',
                columns: containerWidth >= 580 ? 2 : 1,
                maxGridWidth: undefined,
            };
        }
        return { mode: 'shelf', columns: 1, maxGridWidth: undefined };
    }

    const maxFitCols = Math.min(
        QUICK_PICKS_MAX_DESKTOP_COLS,
        Math.floor((containerWidth + QUICK_PICKS_GAP) / (QUICK_PICKS_MIN_DESKTOP_COL_WIDTH + QUICK_PICKS_GAP)),
    );

    if (trackCount > maxFitCols * 3) {
        return { mode: 'shelf', columns: maxFitCols, maxGridWidth: undefined };
    }

    const targetRows = trackCount <= maxFitCols ? 1 : trackCount <= maxFitCols * 2 ? 2 : 3;
    const columns = Math.min(maxFitCols, Math.ceil(trackCount / targetRows));
    const maxColWidth = columns <= 2 ? QUICK_PICKS_MAX_SINGLE_COL_WIDTH : QUICK_PICKS_MAX_COL_WIDTH;

    return {
        mode: 'grid',
        columns,
        maxGridWidth: columns < 4 ? maxWidthForColumns(columns, maxColWidth) : undefined,
    };
}

export function computeShelfScrollState(scrollLeft: number, clientWidth: number, scrollWidth: number): ShelfScrollState {
    if (clientWidth <= 0) {
        return { hasOverflow: false, canPrev: false, canNext: false };
    }
    const hasOverflow = scrollWidth > clientWidth + 2;
    return {
        hasOverflow,
        canPrev: hasOverflow && scrollLeft > 2,
        canNext: hasOverflow && scrollLeft + clientWidth < scrollWidth - 2,
    };
}
