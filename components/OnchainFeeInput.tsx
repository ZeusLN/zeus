import React, { useEffect, useRef, useState } from 'react';
import { Text, TouchableWithoutFeedback, View } from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import LoadingIndicator from './LoadingIndicator';
import TextInput from '../components/TextInput';

import { feeStore, settingsStore } from '../stores/Stores';

import { themeColor } from '../utils/ThemeUtils';
import { localeString } from '../utils/LocaleUtils';
import {
    isPlausibleSatPerVbyte,
    minSatPerVbyte,
    sanitizeFeeRateInput
} from '../utils/FeeUtils';

interface OnchainFeeInputProps {
    navigation: NativeStackNavigationProp<any, any>;
    fee?: string;
    onChangeFee: (fee: string) => void;
    onFeeError?: (error: boolean) => void;
    onNavigateAway?: () => void;
    // the backend picks its own fee rate when none is set, so an empty
    // field is valid
    autoFeeRate?: boolean;
    // the backend takes rates below 1 sat/vB
    subSatFeeRate?: boolean;
}

const hasValidFee = (value?: string): value is string =>
    Boolean(value && Number.isFinite(Number(value)) && Number(value) > 0);

export default function OnchainFeeInput(props: OnchainFeeInputProps) {
    const {
        fee,
        onChangeFee,
        onNavigateAway,
        navigation,
        autoFeeRate,
        subSatFeeRate
    } = props;
    const { settings } = settingsStore;
    const enableMempoolRates = settings?.privacy?.enableMempoolRates;
    const preferredMempoolRate =
        settings?.payments?.preferredMempoolRate || 'fastestFee';

    const [newFee, setNewFee] = useState(fee);
    const [loading, setLoading] = useState(false);
    const [errorOccurredLoadingFees, setErrorOccurredLoadingFees] =
        useState(false);
    const manualFeeSelectedRef = useRef(false);
    const latestFeeRef = useRef(fee);
    latestFeeRef.current = fee;

    useEffect(() => {
        setNewFee(fee);
        if (hasValidFee(fee)) {
            setErrorOccurredLoadingFees(false);
            setLoading(false);
        }
    }, [fee]);

    useEffect(() => {
        let cancelled = false;
        const isStale = () =>
            cancelled ||
            manualFeeSelectedRef.current ||
            hasValidFee(latestFeeRef.current);

        const handleFeeError = () => {
            if (isStale()) return;
            onChangeFee('0');
            setErrorOccurredLoadingFees(true);
            setLoading(false);
            if (props.onFeeError) {
                props.onFeeError(true);
            }
        };

        if (enableMempoolRates) {
            if (hasValidFee(fee)) {
                setNewFee(fee);
                onChangeFee(fee);
                setLoading(false);
                return;
            }
            setLoading(true);
            feeStore
                .getOnchainFeesviaMempool()
                .then((recommendedFees) => {
                    if (isStale()) return;
                    const recommended =
                        recommendedFees?.[preferredMempoolRate] ??
                        recommendedFees?.fastestFee ??
                        '';
                    const feeStr =
                        recommended !== '' && recommended != null
                            ? String(recommended)
                            : '';
                    if (!feeStr) {
                        // getOnchainFeesviaMempool never rejects: it
                        // resolves undefined on any failure (non-200,
                        // network error, or implausible payload). Treat
                        // that as a failure so the error is shown
                        // instead of an empty fee field.
                        handleFeeError();
                        return;
                    }
                    setNewFee(feeStr);
                    onChangeFee(feeStr);
                    setLoading(false);
                })
                .catch(handleFeeError);
        }

        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        const unsubscribe = navigation.addListener('focus', () => {
            if (feeStore.tempFee) {
                manualFeeSelectedRef.current = true;
                setErrorOccurredLoadingFees(false);
                setLoading(false);
                setNewFee(feeStore.tempFee);
                onChangeFee(feeStore.tempFee);
                feeStore.setTempFee('');
            }
        });

        return unsubscribe;
    }, [navigation]);

    return (
        <>
            {enableMempoolRates ? (
                <TouchableWithoutFeedback
                    onPress={() => {
                        if (onNavigateAway) onNavigateAway();
                        navigation.navigate('EditFee', {
                            fee: newFee,
                            subSatFeeRate
                        });
                    }}
                >
                    <View
                        style={{
                            height: 55,
                            justifyContent: 'center',
                            marginTop: 15,
                            borderRadius: 4,
                            marginBottom: 20,
                            borderColor: 'rgba(255, 217, 63, .6)',
                            borderWidth: 3
                        }}
                    >
                        {loading ? (
                            <LoadingIndicator />
                        ) : (
                            <Text
                                style={{
                                    color: errorOccurredLoadingFees
                                        ? themeColor('warning')
                                        : themeColor('text'),
                                    paddingLeft: 15,
                                    fontSize: 18
                                }}
                            >
                                {errorOccurredLoadingFees
                                    ? localeString('views.EditFee.error')
                                    : newFee}
                            </Text>
                        )}
                    </View>
                </TouchableWithoutFeedback>
            ) : (
                <TextInput
                    keyboardType="numeric"
                    placeholder={
                        autoFeeRate
                            ? localeString('general.automatic')
                            : localeString(
                                  'components.OnchainFeeInput.placeholder'
                              )
                    }
                    value={newFee}
                    onChangeText={(text: string) => {
                        const value = subSatFeeRate
                            ? sanitizeFeeRateInput(text, true)
                            : text;
                        setNewFee(value);
                        onChangeFee(value);
                    }}
                    error={
                        !newFee || newFee === '0'
                            ? !autoFeeRate
                            : !isPlausibleSatPerVbyte(
                                  newFee,
                                  minSatPerVbyte(subSatFeeRate)
                              )
                    }
                />
            )}
        </>
    );
}
