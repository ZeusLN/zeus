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
    isValidOnchainFeeRate,
    isWholeSatPerVbyte,
    MAX_SAT_PER_VBYTE,
    MIN_SAT_PER_VBYTE,
    presetForFee
} from '../utils/FeeUtils';
import { localeString } from '../utils/LocaleUtils';
import { themeColor } from '../utils/ThemeUtils';

interface OnchainFeePickerProps {
    fee?: string;
    onChangeFee: (fee: string) => void;
    title?: string;
    requireWholeRate?: boolean;
}

// The same labels EditFee and the preferred rate setting use
const presetLabel = (preset: FeePreset) =>
    localeString(`views.EditFee.${preset}`);

function OnchainFeePicker({
    fee,
    onChangeFee,
    title,
    requireWholeRate = false
}: OnchainFeePickerProps) {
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

    const feeValidationMessage = (value: string) => {
        if (
            requireWholeRate &&
            isPlausibleSatPerVbyte(value) &&
            !isWholeSatPerVbyte(value)
        ) {
            return localeString(
                'components.OnchainFeePicker.wholeSatPerVbyteRequired'
            );
        }
        return localeString('views.EditFee.customFeeOutOfRange')
            .replace('{min}', String(MIN_SAT_PER_VBYTE))
            .replace('{max}', String(MAX_SAT_PER_VBYTE));
    };

    const rateInput = (value: string, onChange: (text: string) => void) => {
        const isInvalid =
            !value || !isValidOnchainFeeRate(value, requireWholeRate);
        return (
            <>
                <TextInput
                    ref={rateInputRef}
                    keyboardType="numeric"
                    placeholder={localeString(
                        'components.OnchainFeeInput.placeholder'
                    )}
                    value={value}
                    onChangeText={onChange}
                    error={isInvalid}
                    style={{ backgroundColor: themeColor('background') }}
                />
                {!!value && !isValidOnchainFeeRate(value, requireWholeRate) && (
                    <Text
                        style={{
                            ...styles.text,
                            color: themeColor('warning')
                        }}
                    >
                        {feeValidationMessage(value)}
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
        if (!fee || !isValidOnchainFeeRate(fee, requireWholeRate)) {
            const summaryMessage = error
                ? localeString('views.EditFee.error')
                : !!fee &&
                  requireWholeRate &&
                  isPlausibleSatPerVbyte(fee) &&
                  !isWholeSatPerVbyte(fee)
                ? localeString(
                      'components.OnchainFeePicker.wholeSatPerVbyteRequired'
                  )
                : localeString('components.OnchainFeeInput.placeholder');
            return (
                <Text style={{ ...styles.text, color: themeColor('warning') }}>
                    {summaryMessage}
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
