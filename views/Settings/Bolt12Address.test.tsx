jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({
    ButtonGroup: 'ButtonGroup'
}));
jest.mock('react-native-nfc-manager', () => ({
    isSupported: jest.fn(async () => false)
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../../utils/buttonGroupStyles', () => ({
    getButtonGroupStyles: () => ({
        selectedButtonStyle: {},
        containerStyle: {},
        innerBorderStyle: {}
    })
}));
jest.mock('../../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        listOffers: jest.fn(),
        createOffer: jest.fn()
    }
}));
jest.mock('../../components/Button', () => 'Button');
jest.mock('../../components/CollapsedQR', () => 'CollapsedQR');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/SuccessErrorMessage', () => ({
    ErrorMessage: 'ErrorMessage'
}));
jest.mock('../../components/TextInput', () => 'TextInput');

import * as React from 'react';
import { render, waitFor } from '@testing-library/react-native';

import BackendUtils from '../../utils/BackendUtils';
import Bolt12AddressSettings from './Bolt12Address';

const listOffersMock = BackendUtils.listOffers as jest.Mock;

describe('Bolt12AddressSettings', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('recovers a legacy BOLT 12 address offer from a later page (>100 offers)', async () => {
        const allOffers = Array.from({ length: 101 }, (_, i) => ({
            offer_id: `offer-${i + 1}`,
            bolt12: `lno1offer${i + 1}`,
            label: i === 100 ? 'alice@twelve.cash' : `Other offer ${i + 1}`,
            active: true,
            index: i + 1
        }));
        listOffersMock.mockImplementation(async (params?: any) => {
            const offset = params?.index_offset ?? 0;
            const limit = params?.num_max_offers ?? 100;
            const page = allOffers
                .filter((offer) => offer.index > offset)
                .slice(0, limit);
            return {
                offers: page,
                last_index_offset: page.length ? page[page.length - 1].index : 0
            };
        });

        const SettingsStore = {
            getSettings: jest.fn(async () => ({
                bolt12Address: { localPart: 'alice' }
            })),
            updateSettings: jest.fn(async () => {})
        };

        await render(
            <Bolt12AddressSettings
                {...({
                    navigation: { goBack: jest.fn() },
                    SettingsStore
                } as any)}
            />
        );

        await waitFor(() => {
            expect(SettingsStore.updateSettings).toHaveBeenCalledWith({
                bolt12Address: {
                    localPart: 'alice',
                    offer: 'lno1offer101'
                }
            });
        });
        expect(listOffersMock).toHaveBeenCalledTimes(2);
    });

    it('ignores description-only offers during legacy address lookup', async () => {
        listOffersMock.mockResolvedValue({
            offers: [
                {
                    offer_id: 'offer-1',
                    bolt12: 'lno1unregistered',
                    description: 'alice@twelve.cash',
                    active: true
                }
            ]
        });

        const SettingsStore = {
            getSettings: jest.fn(async () => ({
                bolt12Address: { localPart: 'alice' }
            })),
            updateSettings: jest.fn(async () => {})
        };

        await render(
            <Bolt12AddressSettings
                {...({
                    navigation: { goBack: jest.fn() },
                    SettingsStore
                } as any)}
            />
        );

        await waitFor(() => {
            expect(listOffersMock).toHaveBeenCalledTimes(1);
        });
        expect(SettingsStore.updateSettings).not.toHaveBeenCalled();
    });

    it('stops paginating and skips persistence when the wallet switches mid-lookup', async () => {
        let connectionSeq = 0;
        let resolveFirstPage!: (value: any) => void;
        const firstPagePromise = new Promise((resolve) => {
            resolveFirstPage = resolve;
        });

        listOffersMock.mockImplementation((params?: any) => {
            if (!params?.index_offset) {
                return firstPagePromise;
            }
            return Promise.resolve({
                offers: [
                    {
                        offer_id: 'wallet-b-match',
                        bolt12: 'lno1walletb',
                        label: 'alice@twelve.cash',
                        active: true,
                        index: 101
                    }
                ],
                last_index_offset: 101
            });
        });

        const SettingsStore = {
            getSettings: jest.fn(async () => ({
                bolt12Address: { localPart: 'alice' }
            })),
            updateSettings: jest.fn(async () => {}),
            getConnectionGuard: jest.fn(() => {
                const seq = connectionSeq;
                return () => connectionSeq === seq;
            })
        };

        await render(
            <Bolt12AddressSettings
                {...({
                    navigation: { goBack: jest.fn() },
                    SettingsStore
                } as any)}
            />
        );

        await waitFor(() => {
            expect(listOffersMock).toHaveBeenCalledTimes(1);
        });

        // Switch wallet before page 1 resolves
        connectionSeq += 1;
        resolveFirstPage({
            offers: Array.from({ length: 100 }, (_, i) => ({
                offer_id: `wallet-a-${i + 1}`,
                bolt12: `lno1a${i + 1}`,
                label: `Other ${i + 1}`,
                active: true,
                index: i + 1
            })),
            last_index_offset: 100
        });

        await Promise.resolve();
        await Promise.resolve();

        expect(listOffersMock).toHaveBeenCalledTimes(1);
        expect(SettingsStore.updateSettings).not.toHaveBeenCalled();
    });
});
