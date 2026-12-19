/**
 * Where each screen's Header ends on screen, by route key.
 *
 * Header reports its bottom edge here whenever it lays out (including after
 * a rotation or a window resize). An off-screen error uses it to tell what
 * is hidden under the header, and the error banner sits just below it, so
 * it never covers the header's Back and right-side buttons. A screen
 * without a Header has no entry.
 */
const headerBottoms = new Map<string, number>();

export const setHeaderBottom = (routeKey: string, bottom: number) => {
    headerBottoms.set(routeKey, bottom);
};

export const clearHeaderBottom = (routeKey: string) => {
    headerBottoms.delete(routeKey);
};

export const getHeaderBottom = (routeKey?: string): number | undefined =>
    routeKey ? headerBottoms.get(routeKey) : undefined;
