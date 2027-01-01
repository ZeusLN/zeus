import * as React from 'react';
import { Alert, View } from 'react-native';
import { Header } from '@rneui/themed';
import { observer } from 'mobx-react';
import { URDecoder } from '@ngraveio/bc-ur';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import LoadingIndicator from '../components/LoadingIndicator';
import QRCodeScanner from '../components/QRCodeScanner';

import handleAnything from '../utils/handleAnything';
import showHandleAnythingError from '../utils/showHandleAnythingError';
import { joinQRs } from '../utils/BbqrUtils';
import { cryptoAccountToWalletExport } from '../utils/CryptoAccountUtils';
import { localeString } from '../utils/LocaleUtils';
import { readBBQr, readUR, ScannedQR } from '../utils/ScannedQRUtils';
import { themeColor } from '../utils/ThemeUtils';

interface HandleAnythingQRProps {
    navigation: NativeStackNavigationProp<any, any>;
}

interface HandleAnythingQRState {
    loading: boolean;
    mode: string;
    totalParts: number;
    parts: Array<string>;
}

@observer
export default class HandleAnythingQRScanner extends React.Component<
    HandleAnythingQRProps,
    HandleAnythingQRState
> {
    decoder: any;
    // Flag to prevent duplicate processing when QR is scanned multiple times
    // while handleAnything is resolving. Using a class property instead of
    // state because setState is async and can't prevent race conditions.
    isProcessing: boolean = false;
    constructor(props: HandleAnythingQRProps) {
        super(props);

        this.state = {
            loading: false,
            mode: 'default',
            totalParts: 0,
            parts: []
        };
    }

    private resetDecoderState = () => {
        this.decoder = null;
        this.setState({ parts: [], totalParts: 0 });
    };

    handleAnythingScanned = async (data: string) => {
        const { navigation } = this.props;

        let read = (): ScannedQR => ({ text: data });

        // BBQR
        if (data.toUpperCase().startsWith('B$')) {
            // Create a new array instead of mutating state
            const parts = [...this.state.parts, data];

            this.setState({
                parts,
                mode: 'BBQr'
            });

            try {
                const joined = joinQRs(parts);
                if (joined?.raw) {
                    read = () => readBBQr(joined);
                } else {
                    return;
                }
            } catch (e) {
                console.log('Error found while decoding BBQr', e);
                return;
            }
        }

        // BC-UR
        if (data.toUpperCase().startsWith('UR:')) {
            if (!this.decoder) this.decoder = new URDecoder();

            // If decoder is already complete, ignore additional frames to prevent over-scanning
            if (this.decoder.isComplete()) {
                return;
            }

            // Check if we've already processed this part to prevent duplicates
            if (this.state.parts.includes(data)) {
                return;
            }

            // Create a new array instead of mutating state
            const parts = [...this.state.parts, data];
            try {
                this.decoder.receivePart(data);
            } catch (e) {
                console.log('Error found while decoding BC-UR part', e);
                this.resetDecoderState();
                return;
            }

            this.setState({
                parts,
                mode: 'BC-UR'
            });

            if (this.decoder.isComplete()) {
                try {
                    if (this.decoder.isSuccess()) {
                        // Get the UR representation of the message
                        const ur = this.decoder.resultUR();

                        if (ur.type === 'crypto-account') {
                            try {
                                const walletExport =
                                    cryptoAccountToWalletExport(ur.cbor);
                                if (!walletExport) {
                                    Alert.alert(
                                        localeString('general.error'),
                                        localeString(
                                            'views.HandleAnythingQRScanner.unsupportedCryptoAccount'
                                        )
                                    );
                                    return;
                                }
                                const text = JSON.stringify(walletExport);
                                read = () => ({ text });
                            } catch (e) {
                                console.log(
                                    'Error found while decoding BC-UR crypto-account',
                                    e
                                );
                                return; // Stop execution to prevent processing incomplete data
                            }
                        } else {
                            try {
                                const scanned = readUR(ur);
                                read = () => scanned;
                            } catch (e) {
                                console.log(
                                    `Error found while decoding BC-UR ${ur.type}`,
                                    e
                                );
                                return; // Stop execution to prevent processing incomplete data
                            }
                        }
                    } else {
                        const error = this.decoder.resultError();
                        console.log('Error found while decoding BC-UR', error);
                        return; // Stop execution to prevent processing incomplete data
                    }
                } finally {
                    // Always reset decoder state after processing (success or failure)
                    // This ensures clean state for next scan
                    this.resetDecoderState();
                }
            } else {
                // Not complete yet, extract total parts info if available
                if (!this.state.totalParts) {
                    const [_, index] = data.split('/');
                    if (index) {
                        const [_, totalParts] = index.split('-');
                        if (totalParts) {
                            this.setState({
                                totalParts: Number(totalParts) || 0
                            });
                        }
                    }
                }

                return;
            }
        }

        // Prevent duplicate processing if already handling a scan
        if (this.isProcessing) return;
        this.isProcessing = true;

        this.setState({
            loading: true
        });

        const open = async () => {
            const scanned = read();
            return 'route' in scanned
                ? scanned.route
                : handleAnything(scanned.text);
        };

        open()
            .then((response) => {
                this.setState({
                    loading: false
                });
                if (response) {
                    const [route, props] = response;
                    navigation.goBack();
                    navigation.navigate(route, props);
                } else {
                    navigation.goBack();
                }
            })
            .catch((err) => {
                // Reset flag on error so user can try scanning again
                this.isProcessing = false;

                showHandleAnythingError(err);

                this.setState({
                    loading: false
                });

                navigation.goBack();
            });
    };

    render() {
        const { navigation } = this.props;
        const { loading, totalParts, parts, mode } = this.state;

        if (loading) {
            return (
                <View
                    style={{
                        flex: 1,
                        backgroundColor: themeColor('background')
                    }}
                >
                    <Header
                        centerComponent={{
                            text: localeString('general.loading'),
                            style: {
                                color: themeColor('text'),
                                fontFamily: 'Roboto-Regular'
                            }
                        }}
                        backgroundColor={themeColor('background')}
                        containerStyle={{
                            borderBottomWidth: 0
                        }}
                    />
                    <View style={{ top: 40 }}>
                        <LoadingIndicator />
                    </View>
                </View>
            );
        }

        return (
            <QRCodeScanner
                handleQRScanned={this.handleAnythingScanned}
                goBack={() => {
                    navigation.goBack();
                }}
                navigation={navigation}
                parts={parts.length}
                totalParts={totalParts}
                mode={mode}
            />
        );
    }
}
