import * as React from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';
import { inject, observer } from 'mobx-react';
import { CheckBox } from '@rneui/themed';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Button from '../../components/Button';
import Header from '../../components/Header';
import LoadingIndicator from '../../components/LoadingIndicator';
import Screen from '../../components/Screen';
import Text from '../../components/Text';

import SettingsStore from '../../stores/SettingsStore';
import { themeColor } from '../../utils/ThemeUtils';
import { localeString } from '../../utils/LocaleUtils';
import {
    LegacyExportFiles,
    deleteLegacyExportPaths,
    isLegacyExportPromptPending,
    listLegacyExportFiles,
    markLegacyExportCleanupDone,
    shareLegacyExportPaths,
    totalLegacyExportFiles
} from '../../utils/LegacyExportUtils';

interface LegacyExportsProps {
    navigation: NativeStackNavigationProp<any, any>;
    SettingsStore: SettingsStore;
}

interface LegacyExportsState {
    loading: boolean;
    busy: boolean;
    scan: LegacyExportFiles | null;
    selectedPaths: string[];
    promptPending: boolean;
    statusMessage: string | null;
}

const allPaths = (scan: LegacyExportFiles): string[] => [
    ...scan.config,
    ...scan.csv,
    ...scan.otherCsv
];

const displayName = (path: string): string => path.split('/').pop() || path;

@inject('SettingsStore')
@observer
export default class LegacyExports extends React.Component<
    LegacyExportsProps,
    LegacyExportsState
> {
    state: LegacyExportsState = {
        loading: true,
        busy: false,
        scan: null,
        selectedPaths: [],
        promptPending: false,
        statusMessage: null
    };

    async componentDidMount() {
        await this.runScan();
    }

    runScan = async (preserveStatus = false) => {
        this.setState((prev) => ({
            loading: true,
            statusMessage: preserveStatus ? prev.statusMessage : null
        }));
        try {
            const [scan, pending] = await Promise.all([
                listLegacyExportFiles(),
                isLegacyExportPromptPending()
            ]);
            let promptPending = pending;
            if (scan && totalLegacyExportFiles(scan) === 0 && promptPending) {
                await markLegacyExportCleanupDone();
                promptPending = false;
            }
            const available = new Set(scan ? allPaths(scan) : []);
            this.setState((prev) => ({
                scan,
                promptPending,
                selectedPaths: prev.selectedPaths.filter((p) =>
                    available.has(p)
                ),
                loading: false
            }));
        } catch (e) {
            console.error('Legacy exports scan failed', e);
            this.setState({
                scan: null,
                selectedPaths: [],
                loading: false
            });
        }
    };

    togglePath = (path: string) => {
        this.setState((prev) => {
            const selected = prev.selectedPaths.includes(path);
            return {
                selectedPaths: selected
                    ? prev.selectedPaths.filter((p) => p !== path)
                    : [...prev.selectedPaths, path]
            };
        });
    };

    toggleSelectAll = () => {
        const { scan, selectedPaths } = this.state;
        if (!scan) return;
        const paths = allPaths(scan);
        const allSelected =
            paths.length > 0 && selectedPaths.length === paths.length;
        this.setState({
            selectedPaths: allSelected ? [] : paths
        });
    };

    handleShareSelected = async () => {
        const { SettingsStore: settingsStore } = this.props;
        const { busy, selectedPaths } = this.state;
        if (busy || selectedPaths.length === 0) return;
        if (settingsStore.loginRequired()) return;

        const paths = [...selectedPaths];
        this.setState({ busy: true, statusMessage: null });
        const { shared, failed } = await shareLegacyExportPaths(paths);
        if (failed) {
            Alert.alert(
                localeString('general.error'),
                localeString('views.Wallet.legacyExports.shareFailed')
            );
            this.setState({ busy: false });
            return;
        }
        if (!shared) {
            this.setState({ busy: false });
            return;
        }
        this.setState({
            busy: false,
            statusMessage: localeString(
                paths.length === 1
                    ? 'views.Tools.legacyExports.sharedNoticeSingular'
                    : 'views.Tools.legacyExports.sharedNotice',
                { count: paths.length }
            )
        });
    };

    confirmDeleteSelected = () => {
        const { SettingsStore: settingsStore } = this.props;
        const { busy, selectedPaths } = this.state;
        if (busy || selectedPaths.length === 0) return;
        if (settingsStore.loginRequired()) return;

        const paths = [...selectedPaths];
        Alert.alert(
            localeString('views.Tools.legacyExports.confirmDeleteTitle'),
            localeString(
                paths.length === 1
                    ? 'views.Tools.legacyExports.confirmDeleteMessageSingular'
                    : 'views.Tools.legacyExports.confirmDeleteMessage',
                { count: paths.length }
            ),
            [
                {
                    text: localeString('general.cancel'),
                    style: 'cancel'
                },
                {
                    text: localeString('general.delete'),
                    style: 'destructive',
                    onPress: () => this.deleteSelected(paths)
                }
            ]
        );
    };

    deleteSelected = async (paths: string[]) => {
        const { SettingsStore: settingsStore } = this.props;
        if (settingsStore.loginRequired()) return;

        this.setState({ busy: true, statusMessage: null });
        const { deleted, remaining } = await deleteLegacyExportPaths(paths);
        if (remaining.length > 0) {
            Alert.alert(
                localeString('general.error'),
                localeString('views.Wallet.legacyExports.deleteFailed')
            );
            this.setState({
                busy: false,
                selectedPaths: remaining,
                statusMessage:
                    deleted.length > 0
                        ? localeString(
                              'views.Tools.legacyExports.deletePartialNotice',
                              {
                                  deleted: deleted.length,
                                  remaining: remaining.length
                              }
                          )
                        : null
            });
            await this.runScan(true);
            return;
        }

        this.setState({
            busy: false,
            selectedPaths: [],
            statusMessage: localeString(
                deleted.length === 1
                    ? 'views.Tools.legacyExports.deletedNoticeSingular'
                    : 'views.Tools.legacyExports.deletedNotice',
                { count: deleted.length }
            )
        });
        await this.runScan(true);
    };

    handleDismissReminder = async () => {
        const { SettingsStore: settingsStore } = this.props;
        if (this.state.busy || settingsStore.loginRequired()) return;

        await markLegacyExportCleanupDone();
        this.setState({
            promptPending: false,
            statusMessage: localeString(
                'views.Tools.legacyExports.reminderDismissed'
            )
        });
    };

    renderFileRows = (paths: string[]) => {
        const { selectedPaths, busy } = this.state;
        const textColor = themeColor('text');
        const secondaryBg = themeColor('secondary');

        return paths.map((path) => (
            <View
                key={path}
                style={[styles.fileRow, { backgroundColor: secondaryBg }]}
            >
                <CheckBox
                    title={displayName(path)}
                    checked={selectedPaths.includes(path)}
                    disabled={busy}
                    onPress={() => this.togglePath(path)}
                    containerStyle={styles.checkboxContainer}
                    textStyle={[styles.checkboxText, { color: textColor }]}
                    checkedColor={textColor}
                />
            </View>
        ));
    };

    render() {
        const { navigation } = this.props;
        const {
            loading,
            busy,
            scan,
            selectedPaths,
            promptPending,
            statusMessage
        } = this.state;

        const textColor = themeColor('text');
        const secondaryTextColor = themeColor('secondaryText');
        const paths = scan ? allPaths(scan) : [];
        const identifiedPaths = scan ? [...scan.config, ...scan.csv] : [];
        const total = paths.length;
        const allSelected = total > 0 && selectedPaths.length === total;
        const onlyOtherCsvRemaining =
            Boolean(scan) &&
            identifiedPaths.length === 0 &&
            (scan?.otherCsv.length ?? 0) > 0;

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('views.Tools.legacyExports.title'),
                        style: { color: textColor }
                    }}
                    navigation={navigation}
                />
                <ScrollView style={styles.content}>
                    <Text style={{ ...styles.paragraph, color: textColor }}>
                        {localeString('views.Tools.legacyExports.explainer')}
                    </Text>

                    {loading && <LoadingIndicator />}

                    {!loading && scan === null && (
                        <View style={styles.section}>
                            <Text
                                style={{
                                    ...styles.paragraph,
                                    color: textColor
                                }}
                            >
                                {localeString(
                                    'views.Tools.legacyExports.scanFailed'
                                )}
                            </Text>
                            <Button
                                title={localeString('general.retry')}
                                onPress={() => this.runScan()}
                                containerStyle={styles.button}
                            />
                        </View>
                    )}

                    {!loading && scan && total === 0 && (
                        <Text style={{ ...styles.paragraph, color: textColor }}>
                            {localeString(
                                'views.Tools.legacyExports.nothingFound'
                            )}
                        </Text>
                    )}

                    {!loading && scan && total > 0 && (
                        <>
                            <CheckBox
                                title={localeString(
                                    'views.Tools.legacyExports.selectAll'
                                )}
                                checked={allSelected}
                                disabled={busy}
                                onPress={this.toggleSelectAll}
                                containerStyle={styles.selectAllContainer}
                                textStyle={[
                                    styles.selectAllText,
                                    { color: textColor }
                                ]}
                                checkedColor={textColor}
                            />

                            {identifiedPaths.length > 0 && (
                                <View style={styles.section}>
                                    <Text
                                        style={{
                                            ...styles.sectionTitle,
                                            color: textColor
                                        }}
                                    >
                                        {localeString(
                                            'views.Tools.legacyExports.zeusExportsHeading'
                                        )}
                                    </Text>
                                    {scan.config.length > 0 && (
                                        <Text
                                            style={{
                                                ...styles.note,
                                                color: secondaryTextColor
                                            }}
                                        >
                                            {localeString(
                                                'views.Wallet.legacyExports.configWarning'
                                            )}
                                        </Text>
                                    )}
                                    {this.renderFileRows(identifiedPaths)}
                                </View>
                            )}

                            {scan.otherCsv.length > 0 && (
                                <View style={styles.section}>
                                    <Text
                                        style={{
                                            ...styles.sectionTitle,
                                            color: textColor
                                        }}
                                    >
                                        {localeString(
                                            'views.Tools.legacyExports.otherCsvsHeading'
                                        )}
                                    </Text>
                                    <Text
                                        style={{
                                            ...styles.note,
                                            color: secondaryTextColor
                                        }}
                                    >
                                        {localeString(
                                            'views.Tools.legacyExports.otherCsvsNote'
                                        )}
                                    </Text>
                                    {this.renderFileRows(scan.otherCsv)}
                                </View>
                            )}

                            <Button
                                title={localeString(
                                    'views.Tools.legacyExports.shareSelected'
                                )}
                                onPress={this.handleShareSelected}
                                disabled={busy || selectedPaths.length === 0}
                                containerStyle={styles.button}
                            />

                            <Button
                                title={localeString(
                                    'views.Tools.legacyExports.deleteSelected'
                                )}
                                onPress={this.confirmDeleteSelected}
                                warning
                                disabled={busy || selectedPaths.length === 0}
                                containerStyle={styles.button}
                            />

                            {promptPending && onlyOtherCsvRemaining && (
                                <Button
                                    title={localeString(
                                        'views.Wallet.legacyExports.dontAskAgain'
                                    )}
                                    onPress={this.handleDismissReminder}
                                    secondary
                                    disabled={busy}
                                    containerStyle={styles.button}
                                />
                            )}
                        </>
                    )}

                    {busy && <LoadingIndicator />}

                    {statusMessage && (
                        <Text style={{ ...styles.paragraph, color: textColor }}>
                            {statusMessage}
                        </Text>
                    )}
                </ScrollView>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    content: {
        paddingHorizontal: 20
    },
    paragraph: {
        fontFamily: 'Roboto-Regular',
        fontSize: 15,
        marginBottom: 14
    },
    section: {
        marginBottom: 14
    },
    sectionTitle: {
        fontFamily: 'Roboto-Bold',
        fontSize: 16,
        marginBottom: 6
    },
    note: {
        fontFamily: 'Roboto-Regular',
        fontSize: 13,
        marginBottom: 8
    },
    selectAllContainer: {
        backgroundColor: 'transparent',
        borderWidth: 0,
        paddingHorizontal: 0,
        marginLeft: 0,
        marginBottom: 8
    },
    selectAllText: {
        fontFamily: 'Roboto-Bold',
        fontSize: 15
    },
    fileRow: {
        borderRadius: 10,
        marginBottom: 8
    },
    checkboxContainer: {
        backgroundColor: 'transparent',
        borderWidth: 0,
        marginLeft: 0
    },
    checkboxText: {
        fontFamily: 'Roboto-Regular',
        fontSize: 14,
        fontWeight: 'normal'
    },
    button: {
        marginVertical: 8
    }
});
