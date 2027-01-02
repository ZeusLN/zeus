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
        createOffer: jest.fn(),
        disableOffer: jest.fn()
    }
}));
jest.mock('../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Pressable
            role="button"
            onPress={() => {
                onPress?.();
            }}
            disabled={disabled}
        >
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../components/CollapsedQR', () => 'CollapsedQR');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/SuccessErrorMessage', () => {
    const { Text } = require('react-native');
    return {
        ErrorMessage: ({ message }: { message: string }) => (
            <Text>{message}</Text>
        )
    };
});
jest.mock('../../components/TextInput', () => {
    const { TextInput } = require('react-native');
    return (props: any) => <TextInput testID="handle-input" {...props} />;
});

import * as React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';

import BackendUtils from '../../utils/BackendUtils';
import Bolt12AddressSettings from './Bolt12Address';

const listOffersMock = BackendUtils.listOffers as jest.Mock;
const createOfferMock = BackendUtils.createOffer as jest.Mock;
const disableOfferMock = BackendUtils.disableOffer as jest.Mock;
const originalFetch = global.fetch;

describe('Bolt12AddressSettings', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        disableOfferMock.mockResolvedValue({ active: false });
    });

    afterEach(() => {
        global.fetch = originalFetch;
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

    it('clears a previous handle-taken error when editing and registering a new handle', async () => {
        createOfferMock
            .mockResolvedValueOnce({ bolt12: 'lno1taken' })
            .mockResolvedValueOnce({ bolt12: 'lno1available' });
        global.fetch = jest
            .fn()
            .mockResolvedValueOnce({ status: 409 })
            .mockResolvedValueOnce({ status: 201 }) as any;

        const SettingsStore = {
            getSettings: jest.fn(async () => ({})),
            updateSettings: jest.fn(async () => {})
        };

        const screen = await render(
            <Bolt12AddressSettings
                {...({
                    navigation: { goBack: jest.fn() },
                    SettingsStore
                } as any)}
            />
        );

        await fireEvent.changeText(screen.getByTestId('handle-input'), 'test');
        await fireEvent.press(
            screen.getByRole('button', {
                name: 'views.Settings.Bolt12Address.requestButton'
            })
        );

        await waitFor(() => {
            expect(
                screen.getByText(
                    'views.Settings.Bolt12Address.error.handleTaken'
                )
            ).toBeTruthy();
        });

        await fireEvent.changeText(
            screen.getByTestId('handle-input'),
            'test001'
        );
        expect(
            screen.queryByText('views.Settings.Bolt12Address.error.handleTaken')
        ).toBeNull();

        await fireEvent.press(
            screen.getByRole('button', {
                name: 'views.Settings.Bolt12Address.requestButton'
            })
        );

        await waitFor(() => {
            expect(
                screen.getByRole('button', {
                    name: 'views.Settings.Bolt12Address.changeButton'
                })
            ).toBeTruthy();
        });
        expect(
            screen.queryByText('views.Settings.Bolt12Address.error.handleTaken')
        ).toBeNull();
        expect(SettingsStore.updateSettings).toHaveBeenCalledWith({
            bolt12Address: {
                localPart: 'test001',
                offer: 'lno1available'
            }
        });
    });

    it('clears a previous error when retrying registration without editing the handle', async () => {
        let resolveRetry!: (value: any) => void;
        const retryFetchPromise = new Promise((resolve) => {
            resolveRetry = resolve;
        });

        createOfferMock.mockResolvedValue({ bolt12: 'lno1alice' });
        global.fetch = jest
            .fn()
            .mockResolvedValueOnce({ status: 500 })
            .mockReturnValueOnce(retryFetchPromise) as any;

        const SettingsStore = {
            getSettings: jest.fn(async () => ({})),
            updateSettings: jest.fn(async () => {})
        };

        const screen = await render(
            <Bolt12AddressSettings
                {...({
                    navigation: { goBack: jest.fn() },
                    SettingsStore
                } as any)}
            />
        );

        await fireEvent.changeText(screen.getByTestId('handle-input'), 'alice');
        await fireEvent.press(
            screen.getByRole('button', {
                name: 'views.Settings.Bolt12Address.requestButton'
            })
        );

        await waitFor(() => {
            expect(
                screen.getByText(
                    'views.Settings.Bolt12Address.error.failedToCreate'
                )
            ).toBeTruthy();
        });

        await fireEvent.press(
            screen.getByRole('button', {
                name: 'views.Settings.Bolt12Address.requestButton'
            })
        );

        await waitFor(() => {
            expect(global.fetch).toHaveBeenCalledTimes(2);
            expect(
                screen.queryByText(
                    'views.Settings.Bolt12Address.error.failedToCreate'
                )
            ).toBeNull();
        });

        resolveRetry({ status: 201 });

        await waitFor(() => {
            expect(
                screen.getByRole('button', {
                    name: 'views.Settings.Bolt12Address.changeButton'
                })
            ).toBeTruthy();
        });
        expect(
            screen.queryByText(
                'views.Settings.Bolt12Address.error.failedToCreate'
            )
        ).toBeNull();
    });

    it('disables a newly created offer when the handle is taken (409)', async () => {
        createOfferMock.mockResolvedValue({
            bolt12: 'lno1taken',
            offer_id: 'offer-taken'
        });
        global.fetch = jest.fn().mockResolvedValue({ status: 409 }) as any;

        const SettingsStore = {
            getSettings: jest.fn(async () => ({})),
            updateSettings: jest.fn(async () => {})
        };

        const screen = await render(
            <Bolt12AddressSettings
                {...({
                    navigation: { goBack: jest.fn() },
                    SettingsStore
                } as any)}
            />
        );

        await fireEvent.changeText(screen.getByTestId('handle-input'), 'alice');
        await fireEvent.press(
            screen.getByRole('button', {
                name: 'views.Settings.Bolt12Address.requestButton'
            })
        );

        await waitFor(() => {
            expect(
                screen.getByText(
                    'views.Settings.Bolt12Address.error.handleTaken'
                )
            ).toBeTruthy();
        });
        expect(disableOfferMock).toHaveBeenCalledWith({
            offer_id: 'offer-taken'
        });
    });

    it('disables a newly created offer on non-201 response and fetch rejection', async () => {
        const consoleErrorSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});

        try {
            createOfferMock
                .mockResolvedValueOnce({
                    bolt12: 'lno1servererr',
                    offer_id: 'offer-500'
                })
                .mockResolvedValueOnce({
                    bolt12: 'lno1neterr',
                    offer_id: 'offer-net'
                });
            global.fetch = jest
                .fn()
                .mockResolvedValueOnce({ status: 500 })
                .mockRejectedValueOnce(new Error('network down')) as any;

            const SettingsStore = {
                getSettings: jest.fn(async () => ({})),
                updateSettings: jest.fn(async () => {})
            };

            const screen = await render(
                <Bolt12AddressSettings
                    {...({
                        navigation: { goBack: jest.fn() },
                        SettingsStore
                    } as any)}
                />
            );

            await fireEvent.changeText(
                screen.getByTestId('handle-input'),
                'alice'
            );
            await fireEvent.press(
                screen.getByRole('button', {
                    name: 'views.Settings.Bolt12Address.requestButton'
                })
            );

            await waitFor(() => {
                expect(
                    screen.getByText(
                        'views.Settings.Bolt12Address.error.failedToCreate'
                    )
                ).toBeTruthy();
            });
            expect(disableOfferMock).toHaveBeenNthCalledWith(1, {
                offer_id: 'offer-500'
            });

            await fireEvent.press(
                screen.getByRole('button', {
                    name: 'views.Settings.Bolt12Address.requestButton'
                })
            );

            await waitFor(() => {
                expect(disableOfferMock).toHaveBeenCalledTimes(2);
            });
            expect(disableOfferMock).toHaveBeenNthCalledWith(2, {
                offer_id: 'offer-net'
            });
            expect(
                screen.getByText(
                    'views.Settings.Bolt12Address.error.failedToCreate'
                )
            ).toBeTruthy();
        } finally {
            consoleErrorSpy.mockRestore();
        }
    });

    it('does not disable a pre-existing CLN offer (created: false) on 409', async () => {
        createOfferMock.mockResolvedValue({
            bolt12: 'lno1existing',
            offer_id: 'offer-existing',
            created: false
        });
        global.fetch = jest.fn().mockResolvedValue({ status: 409 }) as any;

        const SettingsStore = {
            getSettings: jest.fn(async () => ({})),
            updateSettings: jest.fn(async () => {})
        };

        const screen = await render(
            <Bolt12AddressSettings
                {...({
                    navigation: { goBack: jest.fn() },
                    SettingsStore
                } as any)}
            />
        );

        await fireEvent.changeText(screen.getByTestId('handle-input'), 'alice');
        await fireEvent.press(
            screen.getByRole('button', {
                name: 'views.Settings.Bolt12Address.requestButton'
            })
        );

        await waitFor(() => {
            expect(
                screen.getByText(
                    'views.Settings.Bolt12Address.error.handleTaken'
                )
            ).toBeTruthy();
        });
        expect(disableOfferMock).not.toHaveBeenCalled();
    });

    it('still shows the registration error if disabling the orphaned offer fails or returns false', async () => {
        const consoleErrorSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});

        try {
            createOfferMock
                .mockResolvedValueOnce({
                    bolt12: 'lno1taken',
                    offer_id: 'offer-reject'
                })
                .mockResolvedValueOnce({
                    bolt12: 'lno1taken2',
                    offer_id: 'offer-false'
                });
            disableOfferMock
                .mockRejectedValueOnce(new Error('rpc failed'))
                .mockReturnValueOnce(false);
            global.fetch = jest.fn().mockResolvedValue({ status: 409 }) as any;

            const SettingsStore = {
                getSettings: jest.fn(async () => ({})),
                updateSettings: jest.fn(async () => {})
            };

            const screen = await render(
                <Bolt12AddressSettings
                    {...({
                        navigation: { goBack: jest.fn() },
                        SettingsStore
                    } as any)}
                />
            );

            await fireEvent.changeText(
                screen.getByTestId('handle-input'),
                'alice'
            );
            await fireEvent.press(
                screen.getByRole('button', {
                    name: 'views.Settings.Bolt12Address.requestButton'
                })
            );

            await waitFor(() => {
                expect(
                    screen.getByText(
                        'views.Settings.Bolt12Address.error.handleTaken'
                    )
                ).toBeTruthy();
            });
            expect(disableOfferMock).toHaveBeenNthCalledWith(1, {
                offer_id: 'offer-reject'
            });

            await fireEvent.press(
                screen.getByRole('button', {
                    name: 'views.Settings.Bolt12Address.requestButton'
                })
            );

            await waitFor(() => {
                expect(disableOfferMock).toHaveBeenCalledTimes(2);
            });
            expect(
                screen.getByText(
                    'views.Settings.Bolt12Address.error.handleTaken'
                )
            ).toBeTruthy();
        } finally {
            consoleErrorSpy.mockRestore();
        }
    });

    it('does not disable the offer when updateSettings fails after a 201 registration', async () => {
        const consoleErrorSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});

        try {
            createOfferMock.mockResolvedValue({
                bolt12: 'lno1registered',
                offer_id: 'offer-registered'
            });
            global.fetch = jest.fn().mockResolvedValue({ status: 201 }) as any;

            const SettingsStore = {
                getSettings: jest.fn(async () => ({})),
                updateSettings: jest.fn(async () => {
                    throw new Error('storage write failed');
                })
            };

            const screen = await render(
                <Bolt12AddressSettings
                    {...({
                        navigation: { goBack: jest.fn() },
                        SettingsStore
                    } as any)}
                />
            );

            await fireEvent.changeText(
                screen.getByTestId('handle-input'),
                'alice'
            );
            await fireEvent.press(
                screen.getByRole('button', {
                    name: 'views.Settings.Bolt12Address.requestButton'
                })
            );

            await waitFor(() => {
                expect(
                    screen.getByText(
                        'views.Settings.Bolt12Address.error.failedToCreate'
                    )
                ).toBeTruthy();
            });
            expect(disableOfferMock).not.toHaveBeenCalled();
        } finally {
            consoleErrorSpy.mockRestore();
        }
    });

    it('skips disabling the orphaned offer if the wallet switches while registration is in flight', async () => {
        let connectionSeq = 0;
        let resolveFetch!: (value: any) => void;
        const fetchPromise = new Promise((resolve) => {
            resolveFetch = resolve;
        });

        createOfferMock.mockResolvedValue({
            bolt12: 'lno1walleta',
            offer_id: 'offer-wallet-a'
        });
        global.fetch = jest.fn().mockReturnValue(fetchPromise) as any;

        const SettingsStore = {
            getSettings: jest.fn(async () => ({})),
            updateSettings: jest.fn(async () => {}),
            getConnectionGuard: jest.fn(() => {
                const seq = connectionSeq;
                return () => connectionSeq === seq;
            })
        };

        const screen = await render(
            <Bolt12AddressSettings
                {...({
                    navigation: { goBack: jest.fn() },
                    SettingsStore
                } as any)}
            />
        );

        await fireEvent.changeText(screen.getByTestId('handle-input'), 'alice');
        await fireEvent.press(
            screen.getByRole('button', {
                name: 'views.Settings.Bolt12Address.requestButton'
            })
        );

        await waitFor(() => {
            expect(global.fetch).toHaveBeenCalledTimes(1);
        });

        connectionSeq += 1;
        resolveFetch({ status: 409 });

        await waitFor(() => {
            expect(
                screen.getByText(
                    'views.Settings.Bolt12Address.error.handleTaken'
                )
            ).toBeTruthy();
        });
        expect(disableOfferMock).not.toHaveBeenCalled();
    });
});
