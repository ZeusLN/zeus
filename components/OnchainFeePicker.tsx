import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, TextInput as TextInputRN, View } from 'react-native';
import { observer } from 'mobx-react';

import LoadingIndicator from './LoadingIndicator';
import OutlinedButton from './OutlinedButton';
import SectionCard from './SectionCard';
import TextInput from './TextInput';

import { feeStore, modalStore, settingsStore } from '../stores/Stores';

import {
    FEE_PRESET_KEYS,
    FeePreset,
    isPlausibleSatPerVbyte,
    MAX_SAT_PER_VBYTE,
    minSatPerVbyte,
    presetForFee,
    sanitizeFeeRateInput
} from '../utils/FeeUtils';
import { localeString } from '../utils/LocaleUtils';
import { themeColor } from '../utils/ThemeUtils';

interface OnchainFeePickerProps {
    fee?: string;
    onChangeFee: (fee: string) => void;
    title?: string;
    // the backend picks its own fee rate when none is set, so an empty
    // field is valid
    autoFeeRate?: boolean;
    // the backend accepts rates below 1 sat/vB (down to MIN_SUB_SAT_PER_VBYTE)
    subSatFeeRate?: boolean;
}

// The same labels EditFee and the preferred rate setting use
const presetLabel = (preset: FeePreset) =>
    localeString(`views.EditFee.${preset}`);

function OnchainFeePicker({
    fee,
    onChangeFee,
    title,
    autoFeeRate,
    subSatFeeRate
}: OnchainFeePickerProps) {
    const minRate = minSatPerVbyte(subSatFeeRate);
    const { settings } = settingsStore;
    const enableMempoolRates = settings?.privacy?.enableMempoolRates;
    const preferred = settings?.payments?.preferredMempoolRate || 'fastestFee';
    const [recommendedFees, setRecommendedFees] = useState<{
        [key: string]: number;
    }>({});
    const [loading, setLoading] = useState(!!enableMempoolRates);
    const [error, setError] = useState(false);

    const [selected, setSelected] = useState<FeePreset | 'custom' | ''>('');
    const [customFee, setCustomFee] = useState('');
    // Closed by default: the chosen rate shows in the summary
    const [expanded, setExpanded] = useState(false);
    // The last rate this picker reported, to tell a fee set from outside
    // (new route params on Send) apart from our own
    const reported = useRef(fee);
    // Latest fee prop, so an in-flight fetch does not overwrite a rate set
    // from outside while the request is in flight
    const latestFee = useRef(fee);
    latestFee.current = fee;
    const mounted = useRef(true);
    const requestId = useRef(0);
    const rateInputRef = useRef<TextInputRN>(null);

    useEffect(() => {
        if (enableMempoolRates && !expanded) {
            rateInputRef.current?.blur?.();
        }
    }, [enableMempoolRates, expanded]);

    const report = (value: string) => {
        reported.current = value;
        onChangeFee(value);
    };

    // Shows a rate as the matching preset, or as a custom rate
    const show = (value: string, fees: { [key: string]: number }) => {
        const preset = presetForFee(value, fees, preferred);
        setSelected(preset);
        if (preset === 'custom') setCustomFee(value);
    };

    const loadFees = () => {
        if (!enableMempoolRates) return;

        const id = ++requestId.current;
        const isCurrent = () => mounted.current && id === requestId.current;

        const currentGiven = () => {
            const current = latestFee.current;
            return current && Number(current) > 0 ? current : '';
        };

        const fallback = () => {
            if (!isCurrent()) return;
            const current = latestFee.current;
            const given = currentGiven();
            setRecommendedFees({});
            setError(true);
            setLoading(false);
            // nothing to pick from, so open the card and ask for a rate
            setExpanded(true);
            setSelected('custom');
            setCustomFee(given);
            if (given !== current) report(given);
        };

        setError(false);
        setLoading(true);
        feeStore
            .getOnchainFeesviaMempool()
            .then((fees: any) => {
                if (!isCurrent()) return;
                if (!fees || fees.fastestFee === undefined) {
                    fallback();
                    return;
                }
                setRecommendedFees(fees);
                setError(false);
                setLoading(false);
                const current = latestFee.current;
                const rate =
                    currentGiven() ||
                    String(fees[preferred] ?? fees.fastestFee);
                show(rate, fees);
                if (rate !== current) report(rate);
            })
            .catch(fallback);
    };

    useEffect(() => {
        mounted.current = true;
        loadFees();

        return () => {
            mounted.current = false;
        };
    }, []);

    useEffect(() => {
        if (!enableMempoolRates || fee === reported.current) return;
        reported.current = fee;
        if (!error && recommendedFees?.fastestFee !== undefined) {
            show(fee || '', recommendedFees);
        } else {
            setSelected('custom');
            setCustomFee(fee || '');
        }
    }, [fee]);

    const showInfo = () =>
        modalStore.toggleInfoModal({
            title: title || localeString('views.Send.feeSatsVbyte'),
            text: [
                localeString('components.OnchainFeePicker.info.rate'),
                ...(enableMempoolRates
                    ? [localeString('components.OnchainFeePicker.info.presets')]
                    : [])
            ]
        });

    const rateInput = (value: string, onChange: (text: string) => void) => {
        const isUnset = !value || value === '0';
        return (
            <>
                <TextInput
                    ref={rateInputRef}
                    keyboardType="numeric"
                    placeholder={
                        autoFeeRate
                            ? localeString('general.automatic')
                            : localeString(
                                  'components.OnchainFeeInput.placeholder'
                              )
                    }
                    value={value}
                    onChangeText={(text: string) =>
                        onChange(
                            subSatFeeRate
                                ? sanitizeFeeRateInput(text, true)
                                : text
                        )
                    }
                    error={
                        isUnset
                            ? !autoFeeRate
                            : !isPlausibleSatPerVbyte(value, minRate)
                    }
                    style={{ backgroundColor: themeColor('background') }}
                />
                {!!value &&
                    !(autoFeeRate && value === '0') &&
                    !isPlausibleSatPerVbyte(value, minRate) && (
                        <Text
                            style={{
                                ...styles.text,
                                color: themeColor('warning')
                            }}
                        >
                            {localeString('views.EditFee.customFeeOutOfRange')
                                .replace('{min}', String(minRate))
                                .replace('{max}', String(MAX_SAT_PER_VBYTE))}
                        </Text>
                    )}
            </>
        );
    };

    const summary = () => {
        if (loading) {
            return expanded ? (
                <View style={styles.summaryLoadingPlaceholder} />
            ) : (
                <LoadingIndicator size={30} />
            );
        }
        if ((!fee || fee === '0') && autoFeeRate) {
            return (
                <Text
                    style={{ ...styles.summaryText, color: themeColor('text') }}
                >
                    {localeString('general.automatic')}
                </Text>
            );
        }
        if (!fee || !isPlausibleSatPerVbyte(fee, minRate)) {
            return (
                <Text style={{ ...styles.text, color: themeColor('warning') }}>
                    {localeString(
                        error
                            ? 'views.EditFee.error'
                            : 'components.OnchainFeeInput.placeholder'
                    )}
                </Text>
            );
        }
        return (
            <View style={styles.summaryRow}>
                <Text
                    style={{ ...styles.summaryText, color: themeColor('text') }}
                >
                    {selected && selected !== 'custom'
                        ? presetLabel(selected)
                        : localeString('general.custom')}
                </Text>
                <Text
                    style={{
                        ...styles.summaryValue,
                        color: themeColor('text')
                    }}
                >
                    {fee}
                </Text>
            </View>
        );
    };

    return (
        <SectionCard
            title={title || localeString('views.Send.feeSatsVbyte')}
            onInfoPress={showInfo}
            {...(enableMempoolRates
                ? {
                      expanded,
                      onToggle: () => setExpanded(!expanded),
                      summary: summary()
                  }
                : {})}
        >
            <View style={styles.body}>
                {!enableMempoolRates ? (
                    rateInput(fee || '', onChangeFee)
                ) : loading ? (
                    expanded ? (
                        <LoadingIndicator />
                    ) : (
                        <View style={styles.bodyLoadingPlaceholder} />
                    )
                ) : (
                    <>
                        {error ? (
                            <View style={styles.errorRow}>
                                <Text
                                    style={{
                                        ...styles.text,
                                        ...styles.errorText,
                                        color: themeColor('warning')
                                    }}
                                >
                                    {localeString('views.EditFee.error')}
                                </Text>
                                <OutlinedButton
                                    title={localeString('general.retry')}
                                    icon="refresh"
                                    onPress={loadFees}
                                    style={styles.retryButton}
                                />
                            </View>
                        ) : (
                            <View style={styles.presets}>
                                {FEE_PRESET_KEYS.filter(
                                    (key) => recommendedFees?.[key] != null
                                ).map((key) => (
                                    <OutlinedButton
                                        key={key}
                                        title={presetLabel(key)}
                                        value={String(recommendedFees[key])}
                                        selected={selected === key}
                                        onPress={() => {
                                            setSelected(key);
                                            report(
                                                String(recommendedFees[key])
                                            );
                                        }}
                                        style={styles.preset}
                                    />
                                ))}
                                <OutlinedButton
                                    title={localeString('general.custom')}
                                    selected={selected === 'custom'}
                                    onPress={() => {
                                        setSelected('custom');
                                        report(customFee);
                                    }}
                                    style={styles.preset}
                                />
                            </View>
                        )}
                        {selected === 'custom' &&
                            rateInput(customFee, (text: string) => {
                                setCustomFee(text);
                                report(text);
                            })}
                    </>
                )}
            </View>
        </SectionCard>
    );
}

export default observer(OnchainFeePicker);

const styles = StyleSheet.create({
    text: {
        fontFamily: 'Roboto-Regular'
    },
    body: {
        paddingTop: 15
    },
    summaryLoadingPlaceholder: {
        height: 30
    },
    bodyLoadingPlaceholder: {
        height: 40
    },
    summaryRow: {
        flexDirection: 'row',
        alignItems: 'center'
    },
    summaryText: {
        fontSize: 16,
        fontFamily: 'Roboto-Regular'
    },
    summaryValue: {
        fontSize: 16,
        fontFamily: 'Roboto-Medium',
        marginLeft: 8
    },
    presets: {
        flexDirection: 'row',
        flexWrap: 'wrap'
    },
    preset: {
        marginRight: 10,
        marginBottom: 10
    },
    errorRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap'
    },
    errorText: {
        flexShrink: 1,
        marginRight: 10,
        marginBottom: 10
    },
    retryButton: {
        marginBottom: 10
    }
});
