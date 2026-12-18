import * as React from 'react';
import { ScrollView, StyleSheet, View, TouchableOpacity } from 'react-native';
import { inject, observer } from 'mobx-react';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Clipboard from '@react-native-clipboard/clipboard';
import { Chip, Icon, ButtonGroup } from '@rneui/themed';
import Header from '../../components/Header';
import Screen from '../../components/Screen';
import Text from '../../components/Text';
import TextInput from '../../components/TextInput';
import Button from '../../components/Button';
import { ErrorMessage } from '../../components/SuccessErrorMessage';
import { Row } from '../../components/layout/Row';
import { Spacer } from '../../components/layout/Spacer';
import DropdownSetting from '../../components/DropdownSetting';
import ContactStore from '../../stores/ContactStore';
import SettingsStore from '../../stores/SettingsStore';
import { localeString } from '../../utils/LocaleUtils';
import { themeColor } from '../../utils/ThemeUtils';
import AddressUtils from '../../utils/AddressUtils';
import {
    CASHU_LOCK_DURATION_UNITS,
    CASHU_LOCK_PRESETS,
    CashuLockDurationUnit,
    cashuLockDurationIndex,
    encodeCustomLockDuration,
    isCashuLockDurationUnit
} from '../../utils/CashuUtils';
import Scan from '../../assets/images/SVG/Scan.svg';
import ContactIcon from '../../assets/images/SVG/PeersContact.svg';
import { SendEcashParams } from './SendEcash';

export interface CashuLockSettingsParams extends SendEcashParams {
    onSave?: (pubkey: string, duration: string) => void;
    currentLockPubkey?: string;
    currentDuration?: string;
    destination?: string | null;
    hasCashuPubkey?: boolean;
    selectedDurationIndex?: number;
    // Whether the flow that opened this screen already had a saved lock.
    // Forwarded through the contact-picker round trip (CashuLockSettings ->
    // Contacts/ContactDetails -> CashuLockSettings) since that hop pushes a
    // second instance whose own currentLockPubkey param is empty - without
    hasExistingLock?: boolean;
}
interface CashuLockSettingsProps {
    navigation: NativeStackNavigationProp<any, any>;
    ContactStore: ContactStore;
    SettingsStore: SettingsStore;
    route: Route<'CashuLockSettings', CashuLockSettingsParams>;
}
interface CashuLockSettingsState {
    pubkey: string;
    contactName: string;
    duration: string;
    showCustomDuration: boolean;
    customDurationValue: string;
    customDurationUnit: CashuLockDurationUnit;
    showUnitDropdown: boolean;
    memo: string;
    value: string;
    satAmount: string | number;
    error: string;
    hasClipboardContent: boolean;
    isPubkeyValid: boolean;
    selectedDurationIndex: number;
    hasExistingLock: boolean;
}

const DEFAULT_DURATION_UNIT: CashuLockDurationUnit =
    CASHU_LOCK_DURATION_UNITS[0].unit;

const DEFAULT_DURATION_PRESET = CASHU_LOCK_PRESETS[0].id;

@inject('ContactStore', 'SettingsStore')
@observer
export default class CashuLockSettings extends React.Component<
    CashuLockSettingsProps,
    CashuLockSettingsState
> {
    constructor(props: CashuLockSettingsProps) {
        super(props);
        const { route } = props;
        const {
            currentLockPubkey,
            currentDuration,
            contactName,
            memo,
            value,
            satAmount,
            showCustomDuration,
            customDurationValue,
            customDurationUnit,
            duration,
            selectedDurationIndex,
            hasExistingLock
        } = route.params || {};

        this.state = {
            pubkey: currentLockPubkey || '',
            contactName: contactName || '',
            duration: duration || currentDuration || DEFAULT_DURATION_PRESET,
            showCustomDuration: showCustomDuration || false,
            customDurationValue: customDurationValue || '',
            customDurationUnit: isCashuLockDurationUnit(customDurationUnit)
                ? customDurationUnit
                : DEFAULT_DURATION_UNIT,
            showUnitDropdown: false,
            memo: memo || '',
            value: value || '',
            satAmount: satAmount || '',
            error: '',
            hasClipboardContent: false,
            isPubkeyValid: currentLockPubkey
                ? AddressUtils.isValidLightningPubKey(currentLockPubkey)
                : true,
            selectedDurationIndex:
                selectedDurationIndex !== undefined
                    ? selectedDurationIndex
                    : showCustomDuration
                    ? CASHU_LOCK_PRESETS.length
                    : currentDuration
                    ? cashuLockDurationIndex(currentDuration)
                    : 0,
            // A lock exists either if this instance was opened with one
            // directly (currentLockPubkey) or if the contact-picker round
            // trip forwarded that an earlier instance had one.
            hasExistingLock: !!currentLockPubkey || !!hasExistingLock
        };
        this.handleContactSelection = this.handleContactSelection.bind(this);
    }

    componentDidMount() {
        this.props.navigation.addListener('focus', this.handleFocus);
        const { route } = this.props;
        const { showCustomDuration, customDurationValue, customDurationUnit } =
            route.params || {};
        if (showCustomDuration) {
            this.setState({
                showCustomDuration: true,
                selectedDurationIndex: CASHU_LOCK_PRESETS.length,
                customDurationValue: customDurationValue || '',
                customDurationUnit: isCashuLockDurationUnit(customDurationUnit)
                    ? customDurationUnit
                    : DEFAULT_DURATION_UNIT
            });
        }
    }

    componentWillUnmount() {
        this.props.navigation.removeListener('focus', this.handleFocus);
    }

    handleFocus = () => {
        const { route } = this.props;
        const params: CashuLockSettingsParams = route.params || {};
        if (params.destination) {
            this.setState({
                contactName: params.contactName || '',
                pubkey: params.destination,
                duration: params.duration || this.state.duration,
                showCustomDuration:
                    params.showCustomDuration ?? this.state.showCustomDuration,
                customDurationValue:
                    params.customDurationValue ||
                    this.state.customDurationValue,
                customDurationUnit: isCashuLockDurationUnit(
                    params.customDurationUnit
                )
                    ? params.customDurationUnit
                    : this.state.customDurationUnit,
                selectedDurationIndex:
                    params.selectedDurationIndex ??
                    this.state.selectedDurationIndex,
                error: ''
            });
        }
        // Clear all route params: the constructor and componentDidMount read
        // theirs on mount, and the block above reads what the contact picker
        // sends back. `setParams({})` merged into the existing params and left
        // `destination` in place, so this restore re-ran on every later focus
        // and brought back a contact the user had already cleared.
        this.props.navigation.replaceParams({});
    };

    handleContactSelection(pubkey: string) {
        this.setState({
            pubkey,
            error: ''
        });
    }

    validatePubkey = (pubkey: string) => {
        if (!pubkey) {
            return localeString('cashu.pubkeyRequired');
        }
        if (!AddressUtils.isValidLightningPubKey(pubkey)) {
            return localeString('cashu.invalidCashuPubkey');
        }
        return '';
    };

    validateCustomDurationValue = (value: string) => {
        if (!value.trim()) {
            return localeString('cashu.durationRequired');
        }

        const numValue = Number(value);
        if (isNaN(numValue) || numValue <= 0 || !Number.isInteger(numValue)) {
            return localeString('cashu.invalidDurationNumber');
        }

        if (numValue > 999) {
            return localeString('cashu.durationTooLong');
        }

        return '';
    };

    validateForm = (): string => {
        const { pubkey, showCustomDuration, customDurationValue } = this.state;
        if (!pubkey) {
            return localeString('cashu.pubkeyRequired');
        }
        if (!AddressUtils.isValidLightningPubKey(pubkey)) {
            return localeString('cashu.invalidCashuPubkey');
        }
        if (showCustomDuration) {
            return this.validateCustomDurationValue(customDurationValue);
        }
        return '';
    };

    handlePubkeyChange = (text: string) => {
        const cleanedText = text.trim();
        const validationError = this.validatePubkey(cleanedText);
        const isValid = !validationError;

        this.setState({
            pubkey: cleanedText,
            error: validationError,
            isPubkeyValid: isValid
        });
        if (!cleanedText) {
            this.checkClipboardContent();
        }
    };

    handleCustomDurationValueChange = (text: string) => {
        const numericText = text.replace(/[^0-9]/g, '');
        const numValue = parseInt(numericText, 10);

        if (numValue > 999) {
            this.setState({
                error: localeString('cashu.durationTooLong')
            });
            return;
        }

        const error = numericText
            ? this.validateCustomDurationValue(numericText)
            : '';

        this.setState({
            customDurationValue: numericText,
            error
        });
    };

    handleSave = () => {
        const {
            pubkey,
            showCustomDuration,
            customDurationValue,
            customDurationUnit,
            memo,
            value,
            satAmount,
            contactName,
            selectedDurationIndex
        } = this.state;

        const error = this.validateForm();
        if (error) {
            this.setState({ error });
            return;
        }

        const preset = CASHU_LOCK_PRESETS[selectedDurationIndex];
        const finalDuration = showCustomDuration
            ? encodeCustomLockDuration(customDurationValue, customDurationUnit)
            : preset
            ? preset.id
            : DEFAULT_DURATION_PRESET;

        const params: SendEcashParams = {
            pubkey,
            duration: finalDuration,
            fromLockSettings: true,
            memo,
            value,
            satAmount,
            contactName,
            showCustomDuration,
            customDurationValue: showCustomDuration ? customDurationValue : '',
            customDurationUnit: showCustomDuration ? customDurationUnit : ''
        };
        this.props.navigation.popTo('SendEcash', params);
    };

    checkClipboardContent = async () => {
        // with clipboard reading disabled, show the paste button without
        // probing the clipboard; pressing it reads the clipboard
        if (!this.props.SettingsStore.settings.privacy?.clipboard) {
            this.setState({ hasClipboardContent: true });
            return;
        }
        try {
            const text = await Clipboard.getString();
            this.setState({ hasClipboardContent: !!text });
        } catch (error) {
            this.setState({ hasClipboardContent: false });
        }
    };
    handlePaste = async () => {
        try {
            const text = await Clipboard.getString();
            const cleanedText = text.trim();
            // with clipboard reading disabled the paste button shows without
            // probing the clipboard, so it can be pressed with nothing copied.
            // The field is unchanged, so leave its validity alone.
            if (!cleanedText) {
                this.setState({
                    error: localeString('general.clipboardEmpty')
                });
                return;
            }

            const validationError = this.validatePubkey(cleanedText);

            if (!validationError) {
                this.setState({
                    pubkey: cleanedText,
                    error: '',
                    hasClipboardContent: false,
                    isPubkeyValid: true
                });
            } else {
                this.setState({
                    error: validationError,
                    isPubkeyValid: false
                });
            }
        } catch (error) {
            this.setState({
                error: localeString('general.clipboardError'),
                hasClipboardContent: false,
                isPubkeyValid: false
            });
        }
    };

    isFormValid = () => {
        const {
            pubkey,
            showCustomDuration,
            customDurationValue,
            error,
            selectedDurationIndex
        } = this.state;
        const isPubkeyValid =
            pubkey && AddressUtils.isValidLightningPubKey(pubkey) && !error;
        if (showCustomDuration) {
            return isPubkeyValid && customDurationValue && !error;
        }
        return isPubkeyValid && selectedDurationIndex !== undefined;
    };

    // Back cancels: return without params so SendEcash keeps whatever lock
    // it already has, the same as the hardware/gesture back. popTo (rather
    // than goBack) also unwinds a second Lock Settings screen pushed by the
    // contact picker. Removing a lock is the explicit removeLock action.
    onBack = () => {
        this.props.navigation.popTo('SendEcash');
    };

    // Clears every lock field, including contactName: leaving the name
    // behind reopens Lock Settings with a contact chip but no pubkey, and
    // LOCK disabled (#4637).
    removeLock = () => {
        const params: SendEcashParams = {
            fromLockSettings: true,
            pubkey: '',
            contactName: '',
            duration: '',
            showCustomDuration: false,
            customDurationValue: '',
            customDurationUnit: ''
        };
        this.props.navigation.popTo('SendEcash', params);
    };

    render() {
        const { navigation } = this.props;
        const {
            pubkey,
            showCustomDuration,
            customDurationValue,
            customDurationUnit,
            error,
            hasClipboardContent,
            isPubkeyValid,
            contactName,
            selectedDurationIndex,
            hasExistingLock
        } = this.state;
        const isFormValid = this.isFormValid();
        const durationOptions = [
            ...CASHU_LOCK_PRESETS.map((preset) =>
                localeString(preset.labelKey)
            ),
            localeString('general.custom')
        ];

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    onBack={this.onBack}
                    navigateBackOnBackPress={false}
                    centerComponent={{
                        text: localeString('cashu.lockEcash'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                    rightComponent={
                        <View>
                            <TouchableOpacity
                                onPress={() =>
                                    navigation.navigate(
                                        'HandleAnythingQRScanner'
                                    )
                                }
                            >
                                <Scan
                                    fill={themeColor('text')}
                                    width={30}
                                    height={30}
                                />
                            </TouchableOpacity>
                        </View>
                    }
                />

                <ScrollView
                    style={styles.content}
                    contentContainerStyle={{ flexGrow: 1 }}
                    keyboardShouldPersistTaps="handled"
                >
                    {error && <ErrorMessage message={error} />}

                    <Text
                        style={{
                            fontFamily: 'Roboto-Medium',
                            fontSize: 14,
                            color: themeColor('secondaryText'),
                            marginBottom: 8
                        }}
                    >
                        {localeString('cashu.lockEcashDescription')}
                    </Text>

                    <View
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            marginBottom: 5
                        }}
                    >
                        <TextInput
                            placeholder={'02abc...'}
                            value={contactName ? '' : pubkey}
                            onChangeText={this.handlePubkeyChange}
                            onFocus={this.checkClipboardContent}
                            style={{
                                flex: 1,
                                paddingHorizontal: 15,
                                paddingRight: 40
                            }}
                            textColor={
                                isPubkeyValid
                                    ? themeColor('text')
                                    : themeColor('delete')
                            }
                            autoCorrect={false}
                            autoCapitalize="none"
                        />
                        {contactName && (
                            <View
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    position: 'absolute',
                                    left: 10,
                                    top: 22
                                }}
                            >
                                <Chip
                                    title={contactName}
                                    titleStyle={{
                                        ...styles.text,
                                        color: themeColor('background'),
                                        backgroundColor: themeColor('chain')
                                    }}
                                    // @ts-ignore:next-line
                                    type="inline"
                                    containerStyle={{
                                        backgroundColor: themeColor('chain'),
                                        borderRadius: 8,
                                        paddingRight: 24
                                    }}
                                />
                                <TouchableOpacity
                                    onPress={() => {
                                        this.setState({
                                            pubkey: '',
                                            contactName: '',
                                            error: ''
                                        });
                                    }}
                                    style={{
                                        position: 'absolute',
                                        right: 8,
                                        top: 8
                                    }}
                                >
                                    <Icon
                                        name="close-circle"
                                        type="material-design"
                                        size={18}
                                        color={themeColor('background')}
                                    />
                                </TouchableOpacity>
                            </View>
                        )}
                        <TouchableOpacity
                            onPress={() => {
                                const {
                                    memo,
                                    value,
                                    satAmount,
                                    duration,
                                    showCustomDuration,
                                    customDurationValue,
                                    customDurationUnit,
                                    selectedDurationIndex,
                                    hasExistingLock
                                } = this.state;
                                navigation.navigate('Contacts', {
                                    SendScreen: true,
                                    CashuLockSettingsScreen: true,
                                    memo,
                                    value,
                                    satAmount,
                                    duration,
                                    showCustomDuration,
                                    customDurationValue,
                                    customDurationUnit,
                                    selectedDurationIndex,
                                    hasExistingLock
                                });
                            }}
                            style={{ position: 'absolute', right: 10 }}
                        >
                            <ContactIcon
                                fill={themeColor('text')}
                                width={30}
                                height={30}
                            />
                        </TouchableOpacity>
                    </View>

                    {hasClipboardContent && (
                        <Button
                            icon={{
                                type: 'feather',
                                name: 'clipboard',
                                size: 20,
                                color: themeColor('text')
                            }}
                            onPress={this.handlePaste}
                            buttonStyle={{
                                backgroundColor: themeColor('secondary'),
                                borderRadius: 5,
                                height: 48,
                                marginBottom: 15
                            }}
                            containerStyle={{
                                width: '100%'
                            }}
                            titleStyle={{
                                color: themeColor('text'),
                                fontSize: 16,
                                fontFamily: 'Roboto-Medium',
                                marginLeft: 2
                            }}
                            title={localeString('general.paste')}
                        />
                    )}

                    <View
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            marginBottom: 12
                        }}
                    >
                        <Text
                            style={{
                                fontFamily: 'Roboto-Medium',
                                fontSize: 16,
                                color: themeColor('text'),
                                marginRight: 8
                            }}
                        >
                            {localeString('cashu.lockFor')}
                        </Text>
                        <View
                            style={{
                                flex: 1,
                                height: 1,
                                backgroundColor: themeColor('secondaryText'),
                                opacity: 0.15
                            }}
                        />
                    </View>

                    <ButtonGroup
                        onPress={(selectedIndex: number) => {
                            if (selectedIndex === CASHU_LOCK_PRESETS.length) {
                                this.setState({
                                    showCustomDuration: true,
                                    duration: '',
                                    selectedDurationIndex: selectedIndex
                                });
                            } else {
                                const preset =
                                    CASHU_LOCK_PRESETS[selectedIndex];
                                this.setState({
                                    duration: preset
                                        ? preset.id
                                        : DEFAULT_DURATION_PRESET,
                                    showCustomDuration: false,
                                    customDurationValue: '',
                                    error: '',
                                    selectedDurationIndex: selectedIndex
                                });
                            }
                        }}
                        selectedIndex={selectedDurationIndex}
                        buttons={durationOptions}
                        textStyle={{
                            color: themeColor('text')
                        }}
                        selectedTextStyle={{
                            color: themeColor('secondary')
                        }}
                        containerStyle={{
                            backgroundColor: themeColor('secondary'),
                            borderRadius: 12,
                            borderColor: themeColor('secondary')
                        }}
                        innerBorderStyle={{
                            color: themeColor('secondary')
                        }}
                        selectedButtonStyle={{
                            backgroundColor: themeColor('highlight'),
                            borderRadius: 12
                        }}
                    />

                    {showCustomDuration && (
                        <View>
                            <View
                                style={{
                                    padding: 10,
                                    marginBottom: 5
                                }}
                            >
                                <Row style={{ width: '100%' }}>
                                    <TextInput
                                        placeholder={'1-999'}
                                        textColor={themeColor('text')}
                                        keyboardType="numeric"
                                        value={customDurationValue}
                                        style={{
                                            width: '58%'
                                        }}
                                        onChangeText={
                                            this.handleCustomDurationValueChange
                                        }
                                    />
                                    <Spacer width={4} />
                                    <View style={{ flex: 1 }}>
                                        <DropdownSetting
                                            selectedValue={customDurationUnit}
                                            values={CASHU_LOCK_DURATION_UNITS.map(
                                                (item) => ({
                                                    key: item.unit,
                                                    value: item.unit,
                                                    translateKey:
                                                        item.pluralKey,
                                                    description: localeString(
                                                        item.pluralKey
                                                    )
                                                })
                                            )}
                                            onValueChange={(value) => {
                                                if (
                                                    isCashuLockDurationUnit(
                                                        value
                                                    )
                                                ) {
                                                    this.setState({
                                                        customDurationUnit:
                                                            value,
                                                        showUnitDropdown: false
                                                    });
                                                }
                                            }}
                                        />
                                    </View>
                                </Row>
                            </View>
                        </View>
                    )}

                    <View style={styles.bottomButtonContainer}>
                        <Button
                            onPress={this.handleSave}
                            containerStyle={styles.bottomButton}
                            buttonStyle={{
                                backgroundColor: isFormValid
                                    ? themeColor('text')
                                    : themeColor('secondary')
                            }}
                            titleStyle={{
                                color: isFormValid
                                    ? themeColor('secondary')
                                    : themeColor('text')
                            }}
                            disabled={!isFormValid}
                            title={localeString('cashu.lock')}
                        />
                        {hasExistingLock && (
                            <Button
                                onPress={this.removeLock}
                                containerStyle={styles.bottomButton}
                                title={localeString('cashu.removeLock')}
                                secondary
                            />
                        )}
                    </View>
                </ScrollView>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    content: {
        flex: 1,
        padding: 20
    },
    text: {
        fontFamily: 'Roboto-Regular'
    },
    bottomButtonContainer: {
        marginTop: 'auto',
        marginBottom: 20,
        gap: 12
    },
    bottomButton: {
        flex: 1
    },
    cancelButton: {
        height: 48,
        borderRadius: 8
    },
    cancelButtonText: {
        fontSize: 16,
        fontFamily: 'Roboto-Medium'
    }
});
