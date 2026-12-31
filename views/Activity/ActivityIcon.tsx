import React, { useEffect, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { inject, observer } from 'mobx-react';

import LightningSvg from '../../components/SVG/LightningSvg';
import OnChainSvg from '../../components/SVG/OnChainSvg';
import EcashSvg from '../../components/SVG/EcashSvg';
import Payment from '../../models/Payment';
import ContactStore from '../../stores/ContactStore';
import LnurlPayStore, { LnurlPayTransaction } from '../../stores/LnurlPayStore';
import SettingsStore from '../../stores/SettingsStore';
import {
    ActivityRightTitleTheme,
    getActivityLayer
} from '../../utils/ActivityUtils';
import {
    getActivityContactPhoto,
    getActivityLnurlImage
} from '../../utils/ActivityImageUtils';
import { themeColor } from '../../utils/ThemeUtils';

type ActivityImageLookup =
    | { ok: true; transaction?: LnurlPayTransaction }
    | { ok: false };

type ActivityImageCacheEntry = {
    promise: Promise<ActivityImageLookup>;
    status: 'pending' | 'hit' | 'miss' | 'error';
};

export type ActivityImageCache = Map<string, ActivityImageCacheEntry>;

export function pruneActivityImageCacheMisses(
    cache: ActivityImageCache
): ActivityImageCache {
    let hasMiss = false;
    for (const entry of cache.values()) {
        if (entry.status === 'miss') {
            hasMiss = true;
            break;
        }
    }
    if (!hasMiss) return cache;
    const next: ActivityImageCache = new Map();
    for (const [hash, entry] of cache) {
        if (entry.status !== 'miss' && entry.status !== 'error') {
            next.set(hash, entry);
        }
    }
    return next;
}

interface Props {
    item: any;
    imageCache: ActivityImageCache;
    colorTheme: ActivityRightTitleTheme;
    ContactStore?: ContactStore;
    LnurlPayStore?: LnurlPayStore;
    SettingsStore?: SettingsStore;
}

const ActivityIcon = inject(
    'ContactStore',
    'LnurlPayStore',
    'SettingsStore'
)(
    observer(
        ({
            item,
            imageCache,
            colorTheme,
            ContactStore,
            LnurlPayStore,
            SettingsStore
        }: Props) => {
            const hash =
                item instanceof Payment ? item.resolvedPaymentHash || '' : '';
            const [history, setHistory] = useState<{
                hash: string;
                entry: ActivityImageCacheEntry;
                ok: boolean;
                transaction?: LnurlPayTransaction;
            }>();
            const [failedImages, setFailedImages] = useState<{
                item: any;
                uris: string[];
            }>({ item, uris: [] });
            const itemFailedImages =
                failedImages.item === item ? failedImages.uris : [];

            useEffect(() => {
                if (!hash || !LnurlPayStore) return;
                let active = true;
                let entry = imageCache.get(hash);
                if (!entry || entry.status === 'error') {
                    const nextEntry: ActivityImageCacheEntry = {
                        status: 'pending',
                        promise: LnurlPayStore.load(hash)
                            .then((transaction): ActivityImageLookup => {
                                nextEntry.status = transaction ? 'hit' : 'miss';
                                return {
                                    ok: true,
                                    transaction: transaction || undefined
                                };
                            })
                            .catch((): ActivityImageLookup => {
                                nextEntry.status = 'error';
                                if (imageCache.get(hash) === nextEntry) {
                                    imageCache.delete(hash);
                                }
                                return { ok: false };
                            })
                    };
                    entry = nextEntry;
                    imageCache.set(hash, entry);
                }
                const currentEntry = entry;
                currentEntry.promise.then((result) => {
                    if (!active) return;
                    setHistory(
                        result.ok
                            ? {
                                  hash,
                                  entry: currentEntry,
                                  ok: true,
                                  transaction: result.transaction
                              }
                            : { hash, entry: currentEntry, ok: false }
                    );
                });
                return () => {
                    active = false;
                };
            }, [hash, imageCache, LnurlPayStore]);

            const historyLoaded = Boolean(
                hash &&
                    history &&
                    history.hash === hash &&
                    history.entry === imageCache.get(hash) &&
                    history.ok
            );
            const transaction = historyLoaded
                ? history?.transaction
                : undefined;
            const lurkerHidden = Boolean(
                SettingsStore?.settings?.privacy?.lurkerMode &&
                    !SettingsStore?.lurkerExposed
            );
            // Wait for a successful history lookup before matching pubkeys:
            // an LNURL service can host many recipients.
            const contactPhoto =
                !lurkerHidden && (!hash || historyLoaded)
                    ? getActivityContactPhoto(
                          item,
                          ContactStore?.contacts || [],
                          transaction
                      )
                    : undefined;
            const lnurlImage = !lurkerHidden
                ? getActivityLnurlImage(transaction?.metadata?.metadata)
                : undefined;
            const uri = [contactPhoto, lnurlImage].find(
                (image): image is string =>
                    !!image && !itemFailedImages.includes(image)
            );
            const layer = getActivityLayer(item);
            const color = themeColor(colorTheme);
            const LayerIcon =
                layer === 'onchain'
                    ? OnChainSvg
                    : layer === 'ecash'
                    ? EcashSvg
                    : LightningSvg;

            return (
                <View accessible={false} style={styles.container}>
                    <View style={[styles.circle, { borderColor: color }]}>
                        <View
                            pointerEvents="none"
                            style={[
                                StyleSheet.absoluteFill,
                                styles.tint,
                                { backgroundColor: color, opacity: 0.1 }
                            ]}
                        />
                        {uri ? (
                            <Image
                                key={uri}
                                source={{ uri }}
                                style={styles.image}
                                onError={() =>
                                    setFailedImages((prev) => ({
                                        item,
                                        uris:
                                            prev.item === item
                                                ? prev.uris.includes(uri)
                                                    ? prev.uris
                                                    : [...prev.uris, uri]
                                                : [uri]
                                    }))
                                }
                                accessible={false}
                            />
                        ) : (
                            <LayerIcon
                                width={layer === 'ecash' ? 58 : 40}
                                height={layer === 'ecash' ? 58 : 40}
                                circle={false}
                                color={color}
                            />
                        )}
                    </View>
                    {uri && (
                        <View
                            pointerEvents="none"
                            style={[
                                styles.badge,
                                {
                                    backgroundColor: themeColor('background'),
                                    borderColor: color
                                }
                            ]}
                        >
                            <LayerIcon
                                width={layer === 'ecash' ? 38 : 26}
                                height={layer === 'ecash' ? 38 : 26}
                                circle={false}
                                color={color}
                            />
                        </View>
                    )}
                </View>
            );
        }
    )
);

export default ActivityIcon;

// The container is 2px larger than the circle so the badge can overhang the
// circle's border without negative offsets.
const styles = StyleSheet.create({
    container: {
        width: 44,
        height: 44,
        flexShrink: 0
    },
    circle: {
        width: 42,
        height: 42,
        borderRadius: 21,
        borderWidth: 2,
        alignItems: 'center',
        justifyContent: 'center'
    },
    tint: {
        borderRadius: 19
    },
    badge: {
        position: 'absolute',
        right: 0,
        bottom: 0,
        width: 18,
        height: 18,
        borderRadius: 9,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden'
    },
    image: {
        width: 38,
        height: 38,
        borderRadius: 19
    }
});
