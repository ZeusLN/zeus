import React, { useEffect, useRef, useState } from 'react';
import {
    KeyboardAvoidingView,
    Platform,
    ScrollView,
    StyleSheet,
    Switch,
    Text,
    TouchableOpacity,
    View
} from 'react-native';

import Button from '../../components/Button';
import LoadingIndicator from '../../components/LoadingIndicator';
import Modal from '../../components/Modal';
import TextInput from '../../components/TextInput';

import Payment from '../../models/Payment';
import Invoice from '../../models/Invoice';
import ActivityStore, { ActivityItem } from '../../stores/ActivityStore';
import ChannelsStore from '../../stores/ChannelsStore';

import BackendUtils from '../../utils/BackendUtils';
import ActivityFilterUtils from '../../utils/ActivityFilterUtils';
import {
    getLndCreationDateRange,
    getLndInvoiceCreationDateRange
} from '../../utils/LndUtils';
import { localeString } from '../../utils/LocaleUtils';
import { themeColor } from '../../utils/ThemeUtils';
import {
    ActivitySummaryConfig,
    ActivitySummaryGroupBy,
    ActivitySummaryIncompleteReason,
    ActivitySummaryInterval,
    ActivitySummaryProgress,
    fetchPaginatedLndActivity
} from '../../utils/ActivitySummaryUtils';

export interface ActivitySummaryGenerationResult {
    config: ActivitySummaryConfig;
    items: ActivityItem[];
    isIncomplete: boolean;
    incompleteReason?: ActivitySummaryIncompleteReason;
}

interface ActivitySummaryModalProps {
    isVisible: boolean;
    closeModal: () => void;
    activityStore: ActivityStore;
    channelsStore: ChannelsStore;
    initialConfig: ActivitySummaryConfig;
    hasActiveSummary: boolean;
    onApplySummary: (result: ActivitySummaryGenerationResult) => void;
    onClearSummary: () => void;
}

const INTERVALS: ActivitySummaryInterval[] = ['hour', 'day', 'month', 'year'];
const GROUP_BY_OPTIONS: ActivitySummaryGroupBy[] = [
    'memo',
    'destination',
    'memo_and_destination'
];

const parseOptionalSats = (raw: string): number | undefined => {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) return undefined;
    return parsed;
};

const ActivitySummaryModal: React.FC<ActivitySummaryModalProps> = ({
    isVisible,
    closeModal,
    activityStore,
    channelsStore,
    initialConfig,
    hasActiveSummary,
    onApplySummary,
    onClearSummary
}) => {
    const [interval, setInterval] = useState<ActivitySummaryInterval>(
        initialConfig.interval
    );
    const [groupBy, setGroupBy] = useState<ActivitySummaryGroupBy>(
        initialConfig.groupBy
    );
    const [minAmountInput, setMinAmountInput] = useState<string>(
        initialConfig.minimumAmount !== undefined &&
            initialConfig.minimumAmount > 0
            ? String(initialConfig.minimumAmount)
            : ''
    );
    const [maxAmountInput, setMaxAmountInput] = useState<string>(
        initialConfig.maximumAmount !== undefined
            ? String(initialConfig.maximumAmount)
            : ''
    );
    const [showAlongsideNormal, setShowAlongsideNormal] = useState<boolean>(
        initialConfig.showAlongsideNormal
    );
    const [isGenerating, setIsGenerating] = useState(false);
    const [progress, setProgress] = useState<ActivitySummaryProgress>({
        pagesLoaded: 0,
        paymentsLoaded: 0,
        invoicesLoaded: 0
    });
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const cancelledRef = useRef(false);

    useEffect(() => {
        if (!isVisible) return;
        setInterval(initialConfig.interval);
        setGroupBy(initialConfig.groupBy);
        setMinAmountInput(
            initialConfig.minimumAmount !== undefined &&
                initialConfig.minimumAmount > 0
                ? String(initialConfig.minimumAmount)
                : ''
        );
        setMaxAmountInput(
            initialConfig.maximumAmount !== undefined
                ? String(initialConfig.maximumAmount)
                : ''
        );
        setShowAlongsideNormal(initialConfig.showAlongsideNormal);
        setErrorMessage(null);
    }, [isVisible, initialConfig]);

    const handleCancel = () => {
        if (isGenerating) {
            cancelledRef.current = true;
        } else {
            closeModal();
        }
    };

    const handleGenerate = async () => {
        const minimumAmount = parseOptionalSats(minAmountInput);
        const maximumAmount = parseOptionalSats(maxAmountInput);

        if (
            minimumAmount !== undefined &&
            maximumAmount !== undefined &&
            minimumAmount > maximumAmount
        ) {
            setErrorMessage(localeString('views.ActivitySummary.invalidRange'));
            return;
        }

        setErrorMessage(null);
        setIsGenerating(true);
        cancelledRef.current = false;
        setProgress({ pagesLoaded: 0, paymentsLoaded: 0, invoicesLoaded: 0 });

        const config: ActivitySummaryConfig = {
            interval,
            groupBy,
            minimumAmount,
            maximumAmount,
            showAlongsideNormal
        };

        try {
            const effectiveFilters = activityStore.getEffectiveFilters();
            let sourceItems: ActivityItem[] = activityStore.filteredActivity;
            let isIncomplete = false;
            let incompleteReason: ActivitySummaryIncompleteReason | undefined;

            if (BackendUtils.isLNDBased()) {
                const paymentDateRange = getLndCreationDateRange(
                    effectiveFilters.startDate,
                    effectiveFilters.endDate
                );
                const invoiceDateRange = getLndInvoiceCreationDateRange(
                    effectiveFilters.endDate
                );

                const fetched = await fetchPaginatedLndActivity({
                    includePayments:
                        effectiveFilters.lightning && effectiveFilters.sent,
                    includeInvoices:
                        effectiveFilters.lightning && effectiveFilters.received,
                    paymentDateRange,
                    invoiceDateRange,
                    fetchPaymentsPage: (params) =>
                        BackendUtils.getPayments(params),
                    fetchInvoicesPage: (params) =>
                        BackendUtils.getInvoices(params),
                    isCancelled: () => cancelledRef.current,
                    onProgress: (p) => setProgress(p)
                });

                isIncomplete = fetched.isIncomplete;
                incompleteReason = fetched.incompleteReason;

                const paymentModels = fetched.payments.map(
                    (raw: any) => new Payment(raw, channelsStore.nodes)
                );
                const invoiceModels = fetched.invoices.map(
                    (raw: any) => new Invoice(raw)
                );

                // Keep non-Lightning items from the current activity list so
                // "show alongside normal transactions" stays complete.
                const nonLightningItems = activityStore.activity.filter(
                    (item) =>
                        !(item instanceof Payment) && !(item instanceof Invoice)
                );

                const combined: ActivityItem[] = [
                    ...paymentModels,
                    ...invoiceModels,
                    ...nonLightningItems
                ];

                // Apply active filters with amount bounds relaxed to the
                // summary range so transactions outside the summary size range
                // can still appear alongside the summed intervals.
                sourceItems = ActivityFilterUtils.filterActivities(combined, {
                    ...effectiveFilters,
                    minimumAmount: 0,
                    maximumAmount: undefined
                });
            } else {
                isIncomplete = true;
                incompleteReason = 'partial_backend';
                sourceItems = ActivityFilterUtils.filterActivities(
                    activityStore.activity,
                    {
                        ...effectiveFilters,
                        minimumAmount: 0,
                        maximumAmount: undefined
                    }
                );
            }

            onApplySummary({
                config,
                items: sourceItems,
                isIncomplete,
                incompleteReason
            });
            closeModal();
        } catch {
            // Fall back to whatever activity is already loaded and mark
            // the report incomplete so partial sums are never silently trusted.
            onApplySummary({
                config,
                items: activityStore.filteredActivity,
                isIncomplete: true,
                incompleteReason: 'error'
            });
            closeModal();
        } finally {
            setIsGenerating(false);
        }
    };

    const renderPill = <T extends string>(
        value: T,
        selected: boolean,
        label: string,
        onSelect: (v: T) => void
    ) => (
        <TouchableOpacity
            key={value}
            onPress={() => !isGenerating && onSelect(value)}
            style={{
                ...styles.pill,
                backgroundColor: selected
                    ? themeColor('highlight')
                    : themeColor('background'),
                borderColor: selected
                    ? themeColor('highlight')
                    : themeColor('separator')
            }}
        >
            <Text
                style={{
                    ...styles.pillText,
                    color: selected
                        ? themeColor('background')
                        : themeColor('text')
                }}
            >
                {label}
            </Text>
        </TouchableOpacity>
    );

    if (!isVisible) return null;

    return (
        <Modal
            visible={isVisible}
            transparent
            animationType="fade"
            onRequestClose={handleCancel}
        >
            <KeyboardAvoidingView
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
                style={styles.centeredView}
            >
                <View
                    style={{
                        ...styles.modalView,
                        backgroundColor: themeColor('modalBackground')
                    }}
                >
                    <ScrollView showsVerticalScrollIndicator={false}>
                        <Text
                            style={{
                                ...styles.title,
                                color: themeColor('text')
                            }}
                        >
                            {localeString('views.ActivitySummary.title')}
                        </Text>

                        <Text
                            style={{
                                ...styles.notice,
                                color: themeColor('secondaryText')
                            }}
                        >
                            {localeString('views.ActivitySummary.notice')}
                        </Text>

                        <Text
                            style={{
                                ...styles.sectionLabel,
                                color: themeColor('text')
                            }}
                        >
                            {localeString('views.ActivitySummary.interval')}
                        </Text>
                        <View style={styles.pillRow}>
                            {INTERVALS.map((opt) =>
                                renderPill(
                                    opt,
                                    interval === opt,
                                    localeString(
                                        `views.ActivitySummary.interval.${opt}`
                                    ),
                                    setInterval
                                )
                            )}
                        </View>

                        <Text
                            style={{
                                ...styles.sectionLabel,
                                color: themeColor('text')
                            }}
                        >
                            {localeString('views.ActivitySummary.groupBy')}
                        </Text>
                        <View style={styles.pillRow}>
                            {GROUP_BY_OPTIONS.map((opt) =>
                                renderPill(
                                    opt,
                                    groupBy === opt,
                                    localeString(
                                        `views.ActivitySummary.groupBy.${opt}`
                                    ),
                                    setGroupBy
                                )
                            )}
                        </View>

                        <Text
                            style={{
                                ...styles.sectionLabel,
                                color: themeColor('text')
                            }}
                        >
                            {localeString('views.ActivitySummary.sizeRange')}
                        </Text>
                        <View style={styles.rangeRow}>
                            <View>
                                <TextInput
                                    value={minAmountInput}
                                    onChangeText={setMinAmountInput}
                                    placeholder={localeString(
                                        'views.ActivitySummary.minAmountPlaceholder'
                                    )}
                                    keyboardType="numeric"
                                />
                            </View>
                            <View>
                                <TextInput
                                    value={maxAmountInput}
                                    onChangeText={setMaxAmountInput}
                                    placeholder={localeString(
                                        'views.ActivitySummary.maxAmountPlaceholder'
                                    )}
                                    keyboardType="numeric"
                                />
                            </View>
                        </View>

                        <View style={styles.switchRow}>
                            <Text
                                style={{
                                    ...styles.switchLabel,
                                    color: themeColor('text')
                                }}
                            >
                                {localeString(
                                    'views.ActivitySummary.showAlongsideNormal'
                                )}
                            </Text>
                            <Switch
                                value={showAlongsideNormal}
                                onValueChange={setShowAlongsideNormal}
                                disabled={isGenerating}
                            />
                        </View>

                        {errorMessage && (
                            <Text
                                style={{
                                    ...styles.errorText,
                                    color: themeColor('warning')
                                }}
                            >
                                {errorMessage}
                            </Text>
                        )}

                        {isGenerating ? (
                            <View style={styles.progressContainer}>
                                <LoadingIndicator />
                                <Text
                                    style={{
                                        ...styles.progressText,
                                        color: themeColor('secondaryText')
                                    }}
                                >
                                    {localeString(
                                        'views.ActivitySummary.generating',
                                        {
                                            pages: progress.pagesLoaded,
                                            items:
                                                progress.paymentsLoaded +
                                                progress.invoicesLoaded
                                        }
                                    )}
                                </Text>
                                <Button
                                    title={localeString(
                                        'views.ActivitySummary.cancel'
                                    )}
                                    onPress={handleCancel}
                                    secondary
                                    containerStyle={styles.actionButton}
                                />
                            </View>
                        ) : (
                            <View style={styles.buttonGroup}>
                                <Button
                                    title={localeString(
                                        'views.ActivitySummary.generate'
                                    )}
                                    onPress={handleGenerate}
                                    containerStyle={styles.actionButton}
                                />
                                {hasActiveSummary && (
                                    <Button
                                        title={localeString(
                                            'views.ActivitySummary.clear'
                                        )}
                                        onPress={() => {
                                            onClearSummary();
                                            closeModal();
                                        }}
                                        secondary
                                        containerStyle={styles.actionButton}
                                    />
                                )}
                                <Button
                                    title={localeString('general.close')}
                                    onPress={closeModal}
                                    tertiary
                                    containerStyle={styles.actionButton}
                                />
                            </View>
                        )}
                    </ScrollView>
                </View>
            </KeyboardAvoidingView>
        </Modal>
    );
};

const styles = StyleSheet.create({
    centeredView: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        backgroundColor: 'rgba(0,0,0,0.6)',
        padding: 16
    },
    modalView: {
        width: '100%',
        maxHeight: '88%',
        borderRadius: 16,
        padding: 20
    },
    title: {
        fontSize: 20,
        fontWeight: '600',
        fontFamily: 'Roboto-Regular',
        marginBottom: 8
    },
    notice: {
        fontSize: 13,
        fontFamily: 'Roboto-Regular',
        marginBottom: 16,
        lineHeight: 18
    },
    sectionLabel: {
        fontSize: 14,
        fontWeight: '600',
        fontFamily: 'Roboto-Regular',
        marginTop: 8,
        marginBottom: 8
    },
    pillRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 8,
        marginBottom: 8
    },
    pill: {
        paddingVertical: 6,
        paddingHorizontal: 12,
        borderRadius: 16,
        borderWidth: 1
    },
    pillText: {
        fontSize: 13,
        fontFamily: 'Roboto-Regular',
        fontWeight: '500'
    },
    // Side by side, each field is too narrow for "Min sats (optional)"
    // on a phone, so the two inputs stack.
    rangeRow: {
        flexDirection: 'column',
        gap: 10,
        marginBottom: 12
    },
    switchRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginVertical: 12
    },
    switchLabel: {
        flex: 1,
        fontSize: 14,
        fontFamily: 'Roboto-Regular',
        marginRight: 12
    },
    errorText: {
        fontSize: 13,
        fontFamily: 'Roboto-Regular',
        marginBottom: 8
    },
    progressContainer: {
        alignItems: 'center',
        marginTop: 8
    },
    progressText: {
        fontSize: 13,
        fontFamily: 'Roboto-Regular',
        marginVertical: 10,
        textAlign: 'center'
    },
    buttonGroup: {
        marginTop: 8
    },
    actionButton: {
        marginVertical: 4
    }
});

export default ActivitySummaryModal;
