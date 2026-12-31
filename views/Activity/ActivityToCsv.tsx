import React, { useState } from 'react';
import {
    StyleSheet,
    View,
    Alert,
    KeyboardAvoidingView,
    Platform
} from 'react-native';

import Invoice from '../../models/Invoice';
import Payment from '../../models/Payment';
import Transaction from '../../models/Transaction';
import CashuInvoice from '../../models/CashuInvoice';
import CashuPayment from '../../models/CashuPayment';
import CashuToken from '../../models/CashuToken';
import Swap from '../../models/Swap';
import Splice from '../../models/Splice';
import { LSPActivity } from '../../models/LSP';

import Button from '../../components/Button';
import Modal from '../../components/Modal';
import TextInput from '../../components/TextInput';
import LoadingIndicator from '../../components/LoadingIndicator';

import { localeString } from '../../utils/LocaleUtils';
import { themeColor } from '../../utils/ThemeUtils';
import {
    ActivityExportLimitError,
    ActivityExportResult,
    OnActivityExportLimitReached
} from '../../utils/ActivityPagingUtils';
import { promptActivityExportLimit } from './promptActivityExportLimit';
import {
    getFormattedDateTime,
    convertActivityToCsv,
    saveCsvFile,
    CSV_KEYS
} from '../../utils/ActivityCsvUtils';

type ActivityItem =
    | Invoice
    | Payment
    | Transaction
    | CashuInvoice
    | CashuPayment
    | CashuToken
    | Swap
    | Splice
    | LSPActivity;

interface ActivityProps {
    filteredActivity: Array<ActivityItem>;
    fetchActivityForExport?: (
        onLimitReached: OnActivityExportLimitReached
    ) => Promise<ActivityExportResult<ActivityItem> | Array<ActivityItem>>;
    isVisible: boolean;
    closeModal: () => void;
}

const ActivityToCsv: React.FC<ActivityProps> = ({
    filteredActivity,
    fetchActivityForExport,
    isVisible,
    closeModal
}) => {
    const [customFileName, setCustomFileName] = useState('');
    const [isLoading, setIsLoading] = useState(false);

    const closeAndClearInput = () => {
        setCustomFileName('');
        closeModal();
    };

    const downloadCsv = async () => {
        setIsLoading(true);
        setTimeout(async () => {
            try {
                let exportActivity: Array<ActivityItem> = filteredActivity;
                let isPartialExport = false;
                if (fetchActivityForExport) {
                    const result = await fetchActivityForExport(
                        promptActivityExportLimit
                    );
                    if (Array.isArray(result)) {
                        exportActivity = result;
                    } else {
                        if (result.cancelled) {
                            return;
                        }
                        exportActivity = result.items;
                        isPartialExport = result.truncated;
                    }
                }
                const invoiceCsv = await convertActivityToCsv(
                    exportActivity.filter(
                        (item: any) =>
                            item instanceof Invoice ||
                            item instanceof CashuInvoice
                    ),
                    CSV_KEYS.invoice
                );
                const paymentCsv = await convertActivityToCsv(
                    exportActivity.filter(
                        (item: any) =>
                            item instanceof Payment ||
                            item instanceof CashuPayment
                    ),
                    CSV_KEYS.payment
                );
                const transactionCsv = await convertActivityToCsv(
                    exportActivity.filter(
                        (item: any) => item instanceof Transaction
                    ),
                    CSV_KEYS.transaction
                );

                if (!invoiceCsv && !paymentCsv && !transactionCsv) {
                    setIsLoading(false);
                    return;
                }

                const dateTime = getFormattedDateTime();
                const baseFileName = customFileName || `zeus_${dateTime}`;
                if (invoiceCsv)
                    await saveCsvFile(
                        `${baseFileName}_ln_invoices.csv`,
                        invoiceCsv
                    );
                if (paymentCsv)
                    await saveCsvFile(
                        `${baseFileName}_ln_payments.csv`,
                        paymentCsv
                    );
                if (transactionCsv)
                    await saveCsvFile(
                        `${baseFileName}_onchain.csv`,
                        transactionCsv
                    );

                Alert.alert(
                    isPartialExport
                        ? localeString(
                              'views.ActivityExport.partialExportTitle'
                          )
                        : localeString('general.success'),
                    isPartialExport
                        ? localeString(
                              'views.ActivityExport.partialExportSaved'
                          )
                        : localeString('views.ActivityToCsv.csvDownloaded')
                );
                closeModal();
            } catch (err) {
                console.error('Failed to save CSV file:', err);
                Alert.alert(
                    localeString('general.error'),
                    err instanceof ActivityExportLimitError
                        ? localeString('views.ActivityExport.incompleteExport')
                        : localeString('views.ActivityToCsv.csvDownloadFailed')
                );
            } finally {
                setIsLoading(false);
            }
        }, 0);
    };

    return (
        <Modal
            visible={isVisible}
            transparent={true}
            animationType="slide"
            onRequestClose={closeAndClearInput}
        >
            <KeyboardAvoidingView
                behavior={Platform.OS === 'android' ? 'padding' : undefined}
                style={styles.modalOverlay}
            >
                <View
                    style={{
                        width: '80%',
                        backgroundColor: themeColor('background'),
                        padding: 20,
                        borderRadius: 10,
                        alignItems: 'center',
                        elevation: 5
                    }}
                >
                    {isLoading ? (
                        <LoadingIndicator />
                    ) : (
                        <>
                            <TextInput
                                placeholder={localeString(
                                    'views.ActivityToCsv.textInputPlaceholder'
                                )}
                                value={customFileName}
                                onChangeText={setCustomFileName}
                            />
                            <View style={styles.buttonContainer}>
                                <Button
                                    title={localeString(
                                        'views.ActivityToCsv.downloadButton'
                                    )}
                                    onPress={downloadCsv}
                                    buttonStyle={{
                                        marginBottom: 10
                                    }}
                                />
                                <Button
                                    title={localeString('general.close')}
                                    onPress={closeAndClearInput}
                                    secondary
                                />
                            </View>
                        </>
                    )}
                </View>
            </KeyboardAvoidingView>
        </Modal>
    );
};

const styles = StyleSheet.create({
    modalOverlay: {
        flex: 1,
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
        justifyContent: 'center',
        alignItems: 'center'
    },
    buttonContainer: {
        width: '100%',
        marginTop: 20
    }
});

export default ActivityToCsv;
