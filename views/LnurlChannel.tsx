import url from 'url';
import * as React from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { inject, observer } from 'mobx-react';
import querystring from 'querystring-es3';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Button from '../components/Button';
import Header from '../components/Header';
import LoadingIndicator from '../components/LoadingIndicator';
import Screen from '../components/Screen';
import Switch from '../components/Switch';
import {
    SuccessMessage,
    ErrorMessage
} from '../components/SuccessErrorMessage';

import NodeInfoStore from '../stores/NodeInfoStore';

import { getLnurlHost, isLnurlCallbackAllowed } from '../utils/LnurlPayUtils';
import { fetchLnurlUrl } from '../utils/LnurlFetchUtils';
import { localeString } from '../utils/LocaleUtils';
import { themeColor } from '../utils/ThemeUtils';
import NodeUriUtils from '../utils/NodeUriUtils';
import BackendUtils from '../utils/BackendUtils';

interface LnurlChannelProps {
    navigation: NativeStackNavigationProp<any, any>;
    NodeInfoStore: NodeInfoStore;
    route: Route<'LnurlChannel', { lnurlParams: any }>;
}

interface LnurlChannelState {
    domain: string;
    privateChannel: boolean;
    node_pubkey_string: string;
    host: string;
    k1: string;
    loading: boolean;
    peerSuccess: boolean;
    lnurlChannelSuccess: boolean;
    errorMsgPeer: string;
}

@inject('NodeInfoStore')
@observer
export class LnurlChannelView extends React.Component<
    LnurlChannelProps,
    LnurlChannelState
> {
    // synchronous guards - state updates are batched, so a second press or
    // switch toggle can land before a `loading` or `lnurlChannelSuccess`
    // update commits
    private requestInFlight = false;
    private channelRequested = false;
    private unmounted = false;

    constructor(props: LnurlChannelProps) {
        super(props);

        try {
            this.state = this.stateFromProps(props);
        } catch (err: any) {
            this.state = {
                domain: '',
                privateChannel: true,
                node_pubkey_string: '',
                host: '',
                k1: '',
                loading: false,
                peerSuccess: false,
                lnurlChannelSuccess: false,
                errorMsgPeer: ''
            };

            Alert.alert(
                localeString('views.LnurlPay.LnurlPay.invalidParams'),
                err.message,
                [{ text: localeString('general.ok'), onPress: () => void 0 }],
                { cancelable: false }
            );
        }
    }

    stateFromProps(props: LnurlChannelProps) {
        const { route } = props;
        const lnurl = route.params?.lnurlParams;

        const { pubkey, host } = NodeUriUtils.processNodeUri(lnurl.uri);
        // LUD-02 requires node_key@ip:port; without a host there is
        // nothing to dial
        if (!host) {
            throw new Error(localeString('views.OpenChannel.hostRequired'));
        }
        // Refuse a callback that would reach internal infrastructure or
        // leak in cleartext (SSRF-by-callback) here, so Connect stays
        // disabled and the peer is never dialed for a request that would
        // be refused
        if (!isLnurlCallbackAllowed(lnurl.callback).ok) {
            throw new Error(localeString('utils.lnurl.unsafeCallback'));
        }
        // LUD-02 requires a non-empty string k1 to identify the request
        const k1 = typeof lnurl.k1 === 'string' ? lnurl.k1.trim() : '';
        if (!k1) {
            throw new Error(
                localeString('utils.handleAnything.invalidLnurlParams')
            );
        }
        return {
            domain: getLnurlHost(lnurl.callback),
            node_pubkey_string: pubkey,
            host,
            k1,
            privateChannel: true,
            loading: false,
            peerSuccess: false,
            lnurlChannelSuccess: false,
            errorMsgPeer: ''
        };
    }

    componentWillUnmount() {
        this.unmounted = true;
    }

    // only contact the service-supplied peer after explicit user confirmation
    private handleConnectPress = async () => {
        if (this.requestInFlight || this.channelRequested) return;
        this.requestInFlight = true;
        this.setState({ loading: true, errorMsgPeer: '' });

        try {
            const connected = await this.triggerConnect();
            // the user backed out while the connect was pending
            if (!connected || this.unmounted) return;

            const accepted = await this.sendValues();
            if (accepted) await this.persistPeer();
        } catch (error: any) {
            this.setState({ errorMsgPeer: error.toString() });
        } finally {
            this.requestInFlight = false;
            this.setState({ loading: false });
        }
    };

    private connectPeer = (perm: boolean) => {
        const { node_pubkey_string, host } = this.state;
        return BackendUtils.connectPeer({
            addr: {
                pubkey: node_pubkey_string,
                host
            },
            perm
        });
    };

    // The service accepted the request and will open a channel to us. LDK
    // Node only persists the peer of an inbound channel when the graph has
    // an address for it, so persist it here or the channel may not
    // reconnect after a restart. Other backends are already connected and
    // treat this as a no-op or an 'already connected' error.
    private persistPeer = async () => {
        try {
            await this.connectPeer(true);
        } catch {
            // best effort: the channel request already succeeded
        }
    };

    triggerConnect(): Promise<boolean> {
        // don't persist a peer the user hasn't opened a channel with
        return this.connectPeer(false)
            .then(() => {
                this.setState({ peerSuccess: true });
                return true;
            })
            .catch((error: any) => {
                // handle error - branch on the error itself, not on
                // this.state.errorMsgPeer, which setState does not
                // update synchronously
                const errorMsgPeer = error.toString();

                // we're already connected to the peer, so we can proceed.
                // LND reports this as a plain string under generic gRPC
                // Unknown (CLN and LDK Node resolve cleanly instead), so
                // match the specific phrase rather than bare "already".
                if (errorMsgPeer.toLowerCase().includes('already connected')) {
                    this.setState({ peerSuccess: true });
                    return true;
                }

                this.setState({ errorMsgPeer });
                return false;
            });
    }

    async sendValues(): Promise<boolean> {
        const { route, NodeInfoStore } = this.props;
        const { domain, k1 } = this.state;
        const lnurl = route.params?.lnurlParams;
        const u = url.parse(lnurl.callback);
        const qs = querystring.parse(u.query);
        qs.k1 = k1;
        qs.private = this.state.privateChannel ? 1 : 0;

        const { nodeInfo } = NodeInfoStore;
        const pubkey = nodeInfo.getPubkey;

        qs.remoteid = pubkey;
        u.search = querystring.stringify(qs);
        u.query = querystring.stringify(qs);

        let reason: string;
        try {
            const response = await fetchLnurlUrl(url.format(u));
            const httpStatus = response?.info?.()?.status;
            const httpOk =
                typeof httpStatus === 'number' &&
                httpStatus >= 200 &&
                httpStatus < 300;
            const fallbackReason =
                !httpOk && typeof httpStatus === 'number'
                    ? `HTTP ${httpStatus}`
                    : localeString('error.unexpectedResponse');

            let data: any;
            let parsed = false;
            try {
                data = response.json();
                parsed = true;
            } catch {
                // fall back to text body below
            }

            if (parsed) {
                // LUD-02 requires a 2xx response with {"status": "OK"}
                if (httpOk && data?.status === 'OK') {
                    this.channelRequested = true;
                    if (!this.unmounted) {
                        this.setState({
                            peerSuccess: false,
                            lnurlChannelSuccess: true
                        });
                    }
                    return true;
                }

                const serviceReason = [
                    data?.reason,
                    data?.detail,
                    data?.error,
                    data?.message
                ].find(
                    (v: any) => typeof v === 'string' && v.trim().length > 0
                );
                reason = serviceReason ? serviceReason.trim() : fallbackReason;
            } else {
                const text =
                    typeof response?.text === 'function' ? response.text() : '';
                reason =
                    (typeof text === 'string' && text.trim()) || fallbackReason;
            }
        } catch (err: any) {
            reason =
                err?.message ||
                err?.toString?.() ||
                localeString('error.unexpectedResponse');
        }

        if (this.unmounted) return false;
        this.setState({ peerSuccess: false, errorMsgPeer: reason });
        Alert.alert(
            `[error] ${domain} says:`,
            reason,
            [
                {
                    text: localeString('general.ok'),
                    onPress: () => void 0
                }
            ],
            { cancelable: false }
        );
        return false;
    }

    render() {
        const { navigation, route } = this.props;
        const {
            domain,
            privateChannel,
            loading,
            peerSuccess,
            lnurlChannelSuccess,
            errorMsgPeer,
            node_pubkey_string
        } = this.state;
        const lnurl = route.params?.lnurlParams;

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('views.LnurlChannel.title'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />
                <View style={styles.content}>
                    <Text
                        style={{
                            padding: 20,
                            fontSize: 22,
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Medium'
                        }}
                    >
                        {domain}
                    </Text>
                </View>
                <View style={styles.content}>
                    <Text
                        style={{
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }}
                    >
                        {localeString('views.LnurlChannel.uri')}
                        {':'}
                    </Text>
                    <Text
                        style={{
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }}
                    >
                        {lnurl.uri}
                    </Text>

                    <View style={{ padding: 10 }}>
                        <>
                            <Text
                                style={{
                                    top: 10,
                                    color: themeColor('secondaryText'),
                                    fontFamily: 'Roboto-Regular'
                                }}
                            >
                                {localeString(
                                    'views.Wallet.Channels.announced'
                                )}
                            </Text>
                            <Switch
                                value={!privateChannel}
                                disabled={loading || lnurlChannelSuccess}
                                onValueChange={() => {
                                    if (
                                        this.requestInFlight ||
                                        this.channelRequested
                                    ) {
                                        return;
                                    }
                                    this.setState({
                                        privateChannel:
                                            !this.state.privateChannel
                                    });
                                }}
                            />
                        </>
                    </View>
                    <View style={styles.button}>
                        <Button
                            title={localeString('views.LnurlChannel.connect')}
                            icon={{
                                name: 'send',
                                size: 25,
                                color: themeColor('background')
                            }}
                            onPress={this.handleConnectPress}
                            disabled={
                                loading ||
                                lnurlChannelSuccess ||
                                !node_pubkey_string
                            }
                        />
                    </View>

                    <View style={styles.content}>
                        {loading && <LoadingIndicator />}
                        {peerSuccess && (
                            <SuccessMessage
                                message={localeString(
                                    'views.OpenChannel.peerSuccess'
                                )}
                            />
                        )}
                        {lnurlChannelSuccess && (
                            <SuccessMessage
                                message={localeString(
                                    'views.LnurlChannel.success'
                                )}
                            />
                        )}
                        {errorMsgPeer &&
                            !peerSuccess &&
                            !lnurlChannelSuccess && (
                                <ErrorMessage
                                    message={
                                        errorMsgPeer ||
                                        localeString('general.error')
                                    }
                                />
                            )}
                    </View>
                </View>
            </Screen>
        );
    }
}

// The screen copies the request into state when it mounts, and navigate()
// to an open LnurlChannel only swaps its route params. Keying the screen by
// the request mounts a new instance for a new link, so the node that is
// shown is the one dialed, and the callback goes out with its own k1.
export default function LnurlChannel(props: LnurlChannelProps) {
    return (
        <LnurlChannelView
            key={JSON.stringify(props.route?.params?.lnurlParams)}
            {...props}
        />
    );
}

const styles = StyleSheet.create({
    content: {
        paddingLeft: 20,
        paddingRight: 20
    },
    button: {
        paddingTop: 15,
        paddingBottom: 15
    }
});
