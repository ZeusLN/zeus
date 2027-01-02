jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../components/SVG/LightningSvg', () => 'LightningSvg');
jest.mock('../../components/SVG/OnChainSvg', () => 'OnChainSvg');
jest.mock('../../components/SVG/EcashSvg', () => 'EcashSvg');
jest.mock('../../models/Payment', () => class Payment {});
jest.mock('../../stores/ContactStore', () => ({}));
jest.mock('../../stores/LnurlPayStore', () => ({}));
jest.mock('../../stores/SettingsStore', () => ({}));
jest.mock('../../utils/ActivityUtils', () => ({
    getActivityLayer: jest.fn()
}));
jest.mock('../../utils/ActivityImageUtils', () => ({
    getActivityContactPhoto: jest.fn(),
    getActivityLnurlImage: jest.fn()
}));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: jest.fn()
}));

import React from 'react';
import { StyleSheet } from 'react-native';
import { act, render, RenderResult } from '@testing-library/react-native';
import ActivityIcon, {
    ActivityImageCache,
    pruneActivityImageCacheMisses
} from './ActivityIcon';
import LightningSvg from '../../components/SVG/LightningSvg';
import OnChainSvg from '../../components/SVG/OnChainSvg';
import EcashSvg from '../../components/SVG/EcashSvg';
import Payment from '../../models/Payment';
import type { LnurlPayTransaction } from '../../stores/LnurlPayStore';
import { getActivityLayer } from '../../utils/ActivityUtils';
import { themeColor } from '../../utils/ThemeUtils';
import {
    getActivityContactPhoto,
    getActivityLnurlImage
} from '../../utils/ActivityImageUtils';

function payment(hash: string) {
    return Object.assign(Object.create(Payment.prototype), {
        resolvedPaymentHash: hash
    });
}

function transaction(hash: string): LnurlPayTransaction {
    return {
        paymentHash: hash,
        metadata: { metadata: `https://example.com/${hash}.png` }
    } as LnurlPayTransaction;
}

// Queries only return host elements, so match the mocked SVG components and
// React Native's host Image and View by type
function allOfType(renderer: RenderResult, type: unknown) {
    return renderer.container.queryAll((node) => node.type === type);
}

function oneOfType(renderer: RenderResult, type: unknown) {
    const nodes = allOfType(renderer, type);
    expect(nodes).toHaveLength(1);
    return nodes[0];
}

function deferred() {
    let resolve!: (value: LnurlPayTransaction | undefined) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<LnurlPayTransaction | undefined>(
        (done, fail) => {
            resolve = done;
            reject = fail;
        }
    );
    return { promise, resolve, reject };
}

describe('ActivityIcon', () => {
    let imageCache: ActivityImageCache;
    let load: jest.Mock;
    let props: React.ComponentProps<typeof ActivityIcon>;

    beforeEach(() => {
        jest.resetAllMocks();
        jest.mocked(themeColor).mockImplementation(
            (key) =>
                ({
                    success: '#46BE43',
                    error: 'rgb(200, 40, 40)',
                    highlight: 'orange',
                    warning: '#E14C4C',
                    text: 'white',
                    secondaryText: '#A7A9AC',
                    background: '#1F242D'
                }[key])
        );
        imageCache = new Map();
        load = jest.fn().mockResolvedValue(transaction('first'));
        props = {
            item: payment('first'),
            imageCache,
            colorTheme: 'success',
            ContactStore: { contacts: [] },
            LnurlPayStore: { load },
            SettingsStore: {
                settings: { privacy: { lurkerMode: false } },
                lurkerExposed: false
            }
        } as unknown as React.ComponentProps<typeof ActivityIcon>;
        jest.mocked(getActivityLayer).mockReturnValue('lightning');
        jest.mocked(getActivityLnurlImage).mockImplementation(
            (metadata) => metadata
        );
    });

    async function mount(item = props.item) {
        return render(React.createElement(ActivityIcon, { ...props, item }));
    }

    it.each([
        ['success', '#46BE43'],
        ['error', 'rgb(200, 40, 40)'],
        ['highlight', 'orange'],
        ['warning', '#E14C4C'],
        ['text', 'white'],
        ['secondaryText', '#A7A9AC']
    ] as const)('matches the amount theme color %s', async (key, color) => {
        props.colorTheme = key;
        jest.mocked(getActivityLnurlImage).mockReturnValue(undefined);
        const renderer = await mount();
        expect(themeColor).toHaveBeenCalledWith(key);
        expect(oneOfType(renderer, LightningSvg).props.color).toBe(color);
        const views = allOfType(renderer, 'View');
        expect(StyleSheet.flatten(views[1].props.style).borderColor).toBe(
            color
        );
        expect(StyleSheet.flatten(views[2].props.style)).toMatchObject({
            backgroundColor: color,
            opacity: 0.1
        });
    });

    it('waits for history and prioritizes the contact photo over the LNURL image', async () => {
        const lookup = deferred();
        load.mockReturnValue(lookup.promise);
        const contactPhoto = 'https://example.com/contact.png';
        jest.mocked(getActivityContactPhoto).mockReturnValue(contactPhoto);
        const renderer = await mount();

        expect(allOfType(renderer, 'Image')).toHaveLength(0);
        expect(allOfType(renderer, LightningSvg)).toHaveLength(1);
        expect(getActivityContactPhoto).not.toHaveBeenCalled();

        const history = transaction('first');
        await act(async () => lookup.resolve(history));

        expect(getActivityContactPhoto).toHaveBeenLastCalledWith(
            props.item,
            props.ContactStore!.contacts,
            history
        );
        expect(getActivityLnurlImage).toHaveBeenLastCalledWith(
            history.metadata!.metadata
        );
        expect(oneOfType(renderer, 'Image').props.source).toEqual({
            uri: contactPhoto
        });
    });

    it.each([
        ['lightning', LightningSvg],
        ['onchain', OnChainSvg],
        ['ecash', EcashSvg]
    ] as const)(
        'falls back from contact to LNURL to the %s layer on image errors',
        async (layer, LayerIcon) => {
            jest.mocked(getActivityLayer).mockReturnValue(layer);
            jest.mocked(getActivityContactPhoto).mockReturnValue(
                'https://example.com/contact.png'
            );
            const renderer = await mount();
            expect(oneOfType(renderer, 'Image').props.source.uri).toBe(
                'https://example.com/contact.png'
            );
            const badgeIcon = oneOfType(renderer, LayerIcon);
            expect(badgeIcon.props).toMatchObject({
                width: layer === 'ecash' ? 38 : 26,
                height: layer === 'ecash' ? 38 : 26,
                circle: false,
                color: '#46BE43'
            });
            expect(
                StyleSheet.flatten(badgeIcon.parent!.props.style)
            ).toMatchObject({
                position: 'absolute',
                right: 0,
                bottom: 0,
                width: 18,
                height: 18,
                backgroundColor: '#1F242D',
                borderColor: '#46BE43'
            });

            await act(async () => oneOfType(renderer, 'Image').props.onError());
            expect(oneOfType(renderer, 'Image').props.source.uri).toBe(
                'https://example.com/first.png'
            );
            expect(oneOfType(renderer, LayerIcon).props.width).toBe(
                layer === 'ecash' ? 38 : 26
            );

            await act(async () => oneOfType(renderer, 'Image').props.onError());
            expect(allOfType(renderer, 'Image')).toHaveLength(0);
            expect(allOfType(renderer, LayerIcon)).toHaveLength(1);
            expect(oneOfType(renderer, LayerIcon).props).toMatchObject({
                width: layer === 'ecash' ? 58 : 40,
                height: layer === 'ecash' ? 58 : 40,
                circle: false,
                color: '#46BE43'
            });
        }
    );

    it.each([true, false])(
        'ignores a stale lookup when the old hash resolves first: %s',
        async (oldResolvesFirst) => {
            const oldLookup = deferred();
            const newLookup = deferred();
            load.mockImplementation((hash) =>
                hash === 'first' ? oldLookup.promise : newLookup.promise
            );
            const renderer = await mount();
            const newItem = payment('second');
            await renderer.rerender(
                React.createElement(ActivityIcon, {
                    ...props,
                    item: newItem
                })
            );
            expect(load.mock.calls).toEqual([['first'], ['second']]);
            expect(allOfType(renderer, 'Image')).toHaveLength(0);

            if (oldResolvesFirst) {
                await act(async () => oldLookup.resolve(transaction('first')));
                expect(allOfType(renderer, 'Image')).toHaveLength(0);
                expect(getActivityContactPhoto).not.toHaveBeenCalled();
            }
            await act(async () => newLookup.resolve(transaction('second')));
            expect(oneOfType(renderer, 'Image').props.source.uri).toBe(
                'https://example.com/second.png'
            );
            if (!oldResolvesFirst) {
                await act(async () => oldLookup.resolve(transaction('first')));
            }
            expect(oneOfType(renderer, 'Image').props.source.uri).toBe(
                'https://example.com/second.png'
            );
            expect(getActivityContactPhoto).toHaveBeenLastCalledWith(
                newItem,
                props.ContactStore!.contacts,
                transaction('second')
            );
        }
    );

    it('shares pending and completed lookups between icons with the same hash', async () => {
        const lookup = deferred();
        load.mockReturnValue(lookup.promise);
        const first = await mount();
        const second = await mount(payment('first'));
        expect(load).toHaveBeenCalledTimes(1);
        expect(load).toHaveBeenCalledWith('first');
        expect(imageCache.has('first')).toBe(true);
        expect(allOfType(second, 'Image')).toHaveLength(0);

        await act(async () => lookup.resolve(transaction('first')));
        const third = await mount(payment('first'));
        for (const renderer of [first, second, third]) {
            expect(oneOfType(renderer, 'Image').props.source.uri).toBe(
                'https://example.com/first.png'
            );
        }
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('caches successful misses across remounts until pruned', async () => {
        const contactPhoto = 'https://example.com/contact.png';
        jest.mocked(getActivityContactPhoto).mockReturnValue(contactPhoto);
        load.mockResolvedValueOnce(undefined);

        const first = await mount();
        expect(load).toHaveBeenCalledTimes(1);
        expect(imageCache.has('first')).toBe(true);
        expect(oneOfType(first, 'Image').props.source).toEqual({
            uri: contactPhoto
        });

        await first.unmount();
        const second = await mount(payment('first'));
        expect(load).toHaveBeenCalledTimes(1);
        expect(oneOfType(second, 'Image').props.source).toEqual({
            uri: contactPhoto
        });

        const pruned = pruneActivityImageCacheMisses(imageCache);
        expect(pruned).not.toBe(imageCache);
        expect(pruned.has('first')).toBe(false);

        const kept = transaction('first');
        load.mockResolvedValueOnce(kept);
        props.imageCache = pruned;
        jest.mocked(getActivityContactPhoto).mockReturnValue(undefined);
        await second.rerender(
            React.createElement(ActivityIcon, {
                ...props,
                item: payment('first')
            })
        );
        expect(load).toHaveBeenCalledTimes(2);
        expect(oneOfType(second, 'Image').props.source.uri).toBe(
            'https://example.com/first.png'
        );
    });

    it('keeps the layer icon while a pruned miss lookup is pending', async () => {
        const contactPhoto = 'https://example.com/contact.png';
        jest.mocked(getActivityContactPhoto).mockImplementation(
            (_item, _contacts, lnurl) => (lnurl ? undefined : contactPhoto)
        );
        load.mockResolvedValueOnce(undefined);

        const item = payment('first');
        const renderer = await mount(item);
        expect(oneOfType(renderer, 'Image').props.source).toEqual({
            uri: contactPhoto
        });

        const pruned = pruneActivityImageCacheMisses(imageCache);
        const refreshed = deferred();
        load.mockReturnValueOnce(refreshed.promise);
        jest.mocked(getActivityContactPhoto).mockClear();

        await renderer.rerender(
            React.createElement(ActivityIcon, {
                ...props,
                item,
                imageCache: pruned
            })
        );

        expect(load).toHaveBeenCalledTimes(2);
        expect(getActivityContactPhoto).not.toHaveBeenCalled();
        expect(allOfType(renderer, 'Image')).toHaveLength(0);
        expect(oneOfType(renderer, LightningSvg).props).toMatchObject({
            width: 40,
            height: 40
        });

        const kept = transaction('first');
        await act(async () => refreshed.resolve(kept));
        expect(getActivityContactPhoto).toHaveBeenCalledWith(
            item,
            props.ContactStore!.contacts,
            kept
        );
        expect(oneOfType(renderer, 'Image').props.source.uri).toBe(
            'https://example.com/first.png'
        );
    });

    it('prunes misses while keeping hits and retrying copied pending failures', async () => {
        const pending = deferred();
        load.mockImplementation((hash) => {
            if (hash === 'hit') return Promise.resolve(transaction('hit'));
            if (hash === 'miss') return Promise.resolve(undefined);
            return pending.promise;
        });

        const hitItem = payment('hit');
        const hit = await mount(hitItem);
        expect(pruneActivityImageCacheMisses(imageCache)).toBe(imageCache);

        await mount(payment('miss'));
        await mount(payment('pending'));

        const pruned = pruneActivityImageCacheMisses(imageCache);
        expect(pruned.has('hit')).toBe(true);
        expect(pruned.has('miss')).toBe(false);
        expect(pruned.has('pending')).toBe(true);

        props.imageCache = pruned;
        await hit.rerender(
            React.createElement(ActivityIcon, { ...props, item: hitItem })
        );
        expect(oneOfType(hit, 'Image').props.source.uri).toBe(
            'https://example.com/hit.png'
        );
        await mount(payment('hit'));
        expect(load).toHaveBeenCalledTimes(3);

        await act(async () => pending.reject(new Error('storage error')));
        load.mockResolvedValueOnce(transaction('pending'));
        const retried = await mount(payment('pending'));
        expect(load).toHaveBeenCalledTimes(4);
        expect(oneOfType(retried, 'Image').props.source.uri).toBe(
            'https://example.com/pending.png'
        );
    });

    it('keeps the layer icon on lookup failure and retries after evicting the cache', async () => {
        const contactPhoto = 'https://example.com/contact.png';
        jest.mocked(getActivityContactPhoto).mockReturnValue(contactPhoto);
        const failedLookup = deferred();
        load.mockReturnValueOnce(failedLookup.promise);

        const first = await mount();
        const second = await mount(payment('first'));
        expect(load).toHaveBeenCalledTimes(1);

        await act(async () => failedLookup.reject(new Error('storage error')));

        for (const renderer of [first, second]) {
            expect(allOfType(renderer, 'Image')).toHaveLength(0);
            expect(allOfType(renderer, LightningSvg)).toHaveLength(1);
        }
        expect(getActivityContactPhoto).not.toHaveBeenCalled();
        expect(imageCache.has('first')).toBe(false);

        load.mockResolvedValueOnce(undefined);
        const retried = await mount(payment('first'));
        expect(load).toHaveBeenCalledTimes(2);
        expect(getActivityContactPhoto).toHaveBeenCalledWith(
            expect.objectContaining({ resolvedPaymentHash: 'first' }),
            props.ContactStore!.contacts,
            undefined
        );
        expect(oneOfType(retried, 'Image').props.source).toEqual({
            uri: contactPhoto
        });
    });

    it.each([
        ['a payment without a hash', payment('')],
        ['a payment with an undefined hash', Object.create(Payment.prototype)],
        ['a non-payment with a hash field', { resolvedPaymentHash: 'first' }]
    ])('does not load history for %s', async (_description, item) => {
        const renderer = await mount(item);
        expect(load).not.toHaveBeenCalled();
        expect(imageCache.size).toBe(0);
        expect(getActivityContactPhoto).toHaveBeenCalledWith(
            item,
            props.ContactStore!.contacts,
            undefined
        );
        expect(allOfType(renderer, 'Image')).toHaveLength(0);
        expect(allOfType(renderer, LightningSvg)).toHaveLength(1);
    });

    it.each([
        [
            'contact photo',
            'https://example.com/contact.png',
            'https://example.com/contact.png'
        ],
        ['LNURL image', undefined, 'https://example.com/first.png']
    ])(
        'hides %s in Lurker Mode and restores it during temporary exposure',
        async (_label, contactPhoto, expectedUri) => {
            jest.mocked(getActivityContactPhoto).mockReturnValue(contactPhoto);
            props.SettingsStore = {
                settings: { privacy: { lurkerMode: true } },
                lurkerExposed: false
            } as any;

            const renderer = await mount();
            expect(allOfType(renderer, 'Image')).toHaveLength(0);
            expect(oneOfType(renderer, LightningSvg).props).toMatchObject({
                width: 40,
                height: 40
            });

            await renderer.rerender(
                React.createElement(ActivityIcon, {
                    ...props,
                    SettingsStore: {
                        settings: { privacy: { lurkerMode: true } },
                        lurkerExposed: true
                    } as any
                })
            );
            expect(oneOfType(renderer, 'Image').props.source).toEqual({
                uri: expectedUri
            });
            expect(oneOfType(renderer, LightningSvg).props).toMatchObject({
                width: 26,
                height: 26
            });

            await renderer.rerender(
                React.createElement(ActivityIcon, {
                    ...props,
                    SettingsStore: {
                        settings: { privacy: { lurkerMode: true } },
                        lurkerExposed: false
                    } as any
                })
            );
            expect(allOfType(renderer, 'Image')).toHaveLength(0);
            expect(oneOfType(renderer, LightningSvg).props).toMatchObject({
                width: 40,
                height: 40
            });
        }
    );

    it('resets failed image state when reused for a different activity item', async () => {
        const contactPhoto = 'https://example.com/contact.png';
        jest.mocked(getActivityContactPhoto).mockReturnValue(contactPhoto);
        load.mockResolvedValue(undefined);

        const firstPayment = payment('first');
        const renderer = await mount(firstPayment);
        expect(oneOfType(renderer, 'Image').props.source.uri).toBe(
            contactPhoto
        );

        await act(async () => oneOfType(renderer, 'Image').props.onError());
        expect(allOfType(renderer, 'Image')).toHaveLength(0);

        // Re-rendering with the same item keeps the failed image suppressed.
        await renderer.rerender(
            React.createElement(ActivityIcon, { ...props, item: firstPayment })
        );
        expect(allOfType(renderer, 'Image')).toHaveLength(0);

        // Reusing the row for a different payment retries the same URI.
        const secondPayment = payment('second');
        await renderer.rerender(
            React.createElement(ActivityIcon, { ...props, item: secondPayment })
        );
        expect(oneOfType(renderer, 'Image').props.source.uri).toBe(
            contactPhoto
        );
    });
});
