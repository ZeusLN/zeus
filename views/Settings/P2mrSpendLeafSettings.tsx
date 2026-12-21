import * as React from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Header from '../../components/Header';
import P2mrSpendLeafSelector, {
    MultiLeafSpendPath,
    normalizeMultiLeafSpendPath
} from '../../components/P2mrSpendLeafSelector';
import Screen from '../../components/Screen';
import Text from '../../components/Text';
import WeakenedSettingConfirmModal from '../../components/Modals/WeakenedSettingConfirmModal';

import SettingsStore from '../../stores/SettingsStore';
import { localeString } from '../../utils/LocaleUtils';
import {
    isSpendModeWeakened,
    isTripwireEffectiveActive
} from '../../utils/QuantumTripwireUtils';
import { themeColor } from '../../utils/ThemeUtils';

import LdkNode from '../../ldknode/LdkNodeInjection';
import type { ShrincsKeyState } from '../../ldknode/LdkNode.d';

interface P2mrSpendLeafSettingsProps {
    navigation: NativeStackNavigationProp<any, any>;
    SettingsStore: SettingsStore;
}

interface P2mrSpendLeafSettingsState {
    p2mrSpendPath: MultiLeafSpendPath;
    shrincsKeyState: ShrincsKeyState | null;
    switching: boolean;
    pendingWeakenedPath: MultiLeafSpendPath | null;
}

@inject('SettingsStore')
@observer
export default class P2mrSpendLeafSettings extends React.Component<
    P2mrSpendLeafSettingsProps,
    P2mrSpendLeafSettingsState
> {
    private focusListener: any = null;

    constructor(props: P2mrSpendLeafSettingsProps) {
        super(props);
        this.state = {
            p2mrSpendPath: normalizeMultiLeafSpendPath(
                props.SettingsStore.settings?.payments?.p2mrSpendMode
            ),
            shrincsKeyState: null,
            switching: false,
            pendingWeakenedPath: null
        };
    }

    componentDidMount() {
        this.refreshState();
        this.focusListener = this.props.navigation.addListener(
            'focus',
            this.refreshState
        );
    }

    componentWillUnmount() {
        if (this.focusListener) {
            this.focusListener();
        }
    }

    refreshState = async () => {
        try {
            const [p2mrSpendPath, shrincsKeyState] = await Promise.all([
                LdkNode.onchain.p2mrSpendPath(),
                LdkNode.onchain.shrincsKeyState().catch(() => null)
            ]);
            this.setState({
                p2mrSpendPath: normalizeMultiLeafSpendPath(
                    p2mrSpendPath ||
                        this.props.SettingsStore.settings?.payments
                            ?.p2mrSpendMode
                ),
                shrincsKeyState
            });
        } catch (e) {
            console.warn('LDK Node: failed to load P2MR spend mode state:', e);
        }
    };

    applySelectLeaf = async (nextPath: MultiLeafSpendPath) => {
        const previous = this.state.p2mrSpendPath;
        if (previous === nextPath || this.state.switching) {
            this.setState({ pendingWeakenedPath: null });
            return;
        }
        this.setState({
            p2mrSpendPath: nextPath,
            switching: true,
            pendingWeakenedPath: null
        });
        try {
            await LdkNode.onchain.setP2mrSpendPath(nextPath);
            await this.props.SettingsStore.updateSettingsGroup('payments', {
                p2mrSpendMode: nextPath
            });
            await this.refreshState();
        } catch (e) {
            console.error('Failed to switch P2MR spend mode:', e);
            this.setState({ p2mrSpendPath: previous });
        } finally {
            this.setState({ switching: false });
        }
    };

    handleSelectLeaf = async (nextPath: MultiLeafSpendPath) => {
        const tripwireActive = isTripwireEffectiveActive(
            this.props.SettingsStore.settings?.postQuantum
        );
        if (
            tripwireActive &&
            isSpendModeWeakened(nextPath) &&
            this.state.p2mrSpendPath !== nextPath
        ) {
            this.setState({ pendingWeakenedPath: nextPath });
            return;
        }
        await this.applySelectLeaf(nextPath);
    };

    render() {
        const { navigation, SettingsStore } = this.props;
        const {
            p2mrSpendPath,
            shrincsKeyState,
            switching,
            pendingWeakenedPath
        } = this.state;
        const tripwireActive = isTripwireEffectiveActive(
            SettingsStore.settings?.postQuantum
        );

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString(
                            'views.Settings.PostQuantum.spendLeafTitle'
                        ),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />
                <ScrollView
                    style={styles.scroll}
                    contentContainerStyle={styles.content}
                >
                    <Text
                        style={{
                            ...styles.intro,
                            color: themeColor('secondaryText')
                        }}
                    >
                        {localeString(
                            'views.Settings.PostQuantum.spendLeafIntro'
                        )}
                    </Text>

                    <P2mrSpendLeafSelector
                        value={p2mrSpendPath}
                        shrincsKeyState={shrincsKeyState}
                        disabled={switching}
                        showHeader={false}
                        tripwireActive={tripwireActive}
                        onChange={this.handleSelectLeaf}
                    />
                </ScrollView>
                <WeakenedSettingConfirmModal
                    isOpen={pendingWeakenedPath !== null}
                    testID="spend-mode-weakened-confirm-modal"
                    message={localeString(
                        'views.Settings.PostQuantum.tripwire.weakenedSpendModeBody'
                    )}
                    onCancel={() =>
                        this.setState({ pendingWeakenedPath: null })
                    }
                    onConfirm={() => {
                        if (pendingWeakenedPath) {
                            this.applySelectLeaf(pendingWeakenedPath);
                        }
                    }}
                />
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    scroll: {
        flex: 1
    },
    content: {
        paddingHorizontal: 16,
        paddingTop: 12,
        paddingBottom: 32
    },
    intro: {
        fontFamily: 'Roboto-Regular',
        fontSize: 14,
        lineHeight: 20,
        marginBottom: 16
    }
});
