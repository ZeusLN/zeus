import * as React from 'react';
import {
    ScrollView,
    Text,
    View,
    KeyboardAvoidingView,
    Platform,
    TouchableOpacity
} from 'react-native';
import { Button, Icon, ListItem } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import isEqual from 'lodash/isEqual';
import DateTimePicker from '@react-native-community/datetimepicker';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import BackendUtils from '../../utils/BackendUtils';
import { getSupportedActivityFilters } from '../../utils/ActivityFilterSupportUtils';
import DateTimeUtils from '../../utils/DateTimeUtils';
import { localeString } from '../../utils/LocaleUtils';
import { themeColor } from '../../utils/ThemeUtils';

import ActivityStore, {
    DEFAULT_FILTERS,
    Filter,
    SERVICES_CONFIG
} from '../../stores/ActivityStore';
import SettingsStore from '../../stores/SettingsStore';
import NodeInfoStore from '../../stores/NodeInfoStore';
import SwapStore from '../../stores/SwapStore';

import Header from '../../components/Header';
import Modal from '../../components/Modal';
import Screen from '../../components/Screen';
import Switch from '../../components/Switch';
import TextInput from '../../components/TextInput';
import Accordion, { AnimatedRotateWrapper } from '../../components/Accordion';

import { LSPOrderState } from '../../models/LSP';
import { SwapState } from '../../models/Swap';

import CaretDown from '../../assets/images/SVG/Caret Down.svg';

// The states each swap row offers. swapFilter holds every SwapState for both
// groups, so what a group shows, and what a tap decides from, is read from
// these lists and not from all the keys.
export const SWAP_FILTER_STATES: Record<'submarine' | 'reverse', SwapState[]> =
    {
        submarine: [
            SwapState.InvoiceSet,
            SwapState.TransactionClaimPending,
            SwapState.TransactionMempool,
            SwapState.TransactionConfirmed,
            SwapState.TransactionClaimed,
            SwapState.InvoicePending,
            SwapState.InvoicePaid,
            SwapState.TransactionRefunded,
            SwapState.InvoiceFailedToPay,
            SwapState.SwapExpired,
            SwapState.TransactionLockupFailed
        ],
        reverse: [
            SwapState.Created,
            SwapState.TransactionMempool,
            SwapState.TransactionFailed,
            SwapState.TransactionConfirmed,
            SwapState.InvoiceSettled,
            SwapState.TransactionRefunded,
            SwapState.SwapExpired,
            SwapState.InvoiceExpired
        ]
    };

interface ActivityFilterProps {
    navigation: NativeStackNavigationProp<any, any>;
    ActivityStore: ActivityStore;
    SettingsStore: SettingsStore;
    SwapStore: SwapStore;
    NodeInfoStore: NodeInfoStore;
}

interface ActivityFilterState {
    setStartDate: boolean;
    setEndDate: boolean;
    workingStartDate: any;
    workingEndDate: any;
    expandedSections: {
        services: boolean;
        swaps: boolean;
        lsps1: boolean;
        lsps7: boolean;
        submarine: boolean;
        reverse: boolean;
    };
}

@inject('ActivityStore', 'SettingsStore', 'SwapStore', 'NodeInfoStore')
@observer
export default class ActivityFilter extends React.Component<
    ActivityFilterProps,
    ActivityFilterState
> {
    state = {
        setStartDate: false,
        setEndDate: false,
        workingStartDate: new Date(),
        workingEndDate: new Date(),
        expandedSections: {
            services: false,
            swaps: false,
            lsps1: false,
            lsps7: false,
            submarine: false,
            reverse: false
        }
    };

    getParentState = (children: boolean[]): 'off' | 'partial' | 'full' => {
        if (children.every((state) => state === true)) {
            return 'full';
        }
        if (children.every((state) => state === false)) {
            return 'off';
        }
        return 'partial';
    };

    getCombinedState = (
        childStatuses: ('off' | 'partial' | 'full')[]
    ): 'off' | 'partial' | 'full' => {
        if (childStatuses.every((status) => status === 'full')) {
            return 'full';
        }
        if (childStatuses.every((status) => status === 'off')) {
            return 'off';
        }
        return 'partial';
    };

    updateAllChildStates = (filterState: any, newValue: boolean) => {
        const newState = { ...filterState };

        if (newState) {
            Object.keys(newState).forEach((key) => {
                newState[key] = newValue;
            });
        }
        return newState;
    };

    getSupported = () =>
        getSupportedActivityFilters({
            testnet: !!this.props.NodeInfoStore?.testnet,
            lightningAddressEnabled:
                !!this.props.SettingsStore?.settings?.lightningAddress?.enabled,
            cashuEnabled:
                !!this.props.SettingsStore?.settings?.ecash?.enableCashu
        });

    // The state of a swap row, from the states it shows
    getSwapGroupState = (filters: Filter, group: 'submarine' | 'reverse') =>
        this.getParentState(
            SWAP_FILTER_STATES[group].map(
                (state) => filters.swapFilter[group][state]
            )
        );

    // The state of each service, from its children (what the switches show)
    getServiceStates = (filters: Filter) => ({
        swaps: this.getCombinedState([
            this.getSwapGroupState(filters, 'submarine'),
            this.getSwapGroupState(filters, 'reverse')
        ]),
        lsps1: this.getParentState(Object.values(filters.lsps1State)),
        lsps7: this.getParentState(Object.values(filters.lsps7State))
    });

    // The services whose filters are shown for the connected node
    getShownServices = () => {
        const supported = this.getSupported();
        return (
            Object.keys(SERVICES_CONFIG) as (keyof typeof SERVICES_CONFIG)[]
        ).filter((service) => supported[service]);
    };

    handleToggle = async (path: string | (string | SwapState)[]) => {
        const { ActivityStore, SettingsStore } = this.props;
        const { filters, setFilters } = ActivityStore;
        const locale = SettingsStore.settings.locale;

        // The JSON round-trip deep-clones the filters but turns the
        // startDate/endDate Date instances into ISO strings, which throws
        // downstream (getFullYear in ActivityFilterUtils).
        // Revive them like ActivityStore.getFilters does.
        const newFilters: Filter = JSON.parse(
            JSON.stringify(filters),
            (key, value) =>
                (key === 'startDate' || key === 'endDate') && value
                    ? new Date(value)
                    : value
        );

        const toggleAllSwapFilters = (shouldTurnOn: boolean) => {
            newFilters.swaps = shouldTurnOn;
            newFilters.submarine = shouldTurnOn;
            newFilters.reverse = shouldTurnOn;
            Object.keys(newFilters.swapFilter.submarine).forEach(
                (s) =>
                    (newFilters.swapFilter.submarine[s as SwapState] =
                        shouldTurnOn)
            );
            Object.keys(newFilters.swapFilter.reverse).forEach(
                (s) =>
                    (newFilters.swapFilter.reverse[s as SwapState] =
                        shouldTurnOn)
            );
        };

        if (Array.isArray(path)) {
            const [group, state] = path as [
                'submarine' | 'reverse' | 'lsps1State' | 'lsps7State',
                any
            ];

            if (group === 'submarine' || group === 'reverse') {
                const swapState = state as SwapState;
                const isTurningOn = !filters.swapFilter[group][swapState];
                newFilters.swapFilter[group][swapState] = isTurningOn;

                if (isTurningOn) {
                    newFilters[group] = true;
                    newFilters.swaps = true;
                } else {
                    if (this.getSwapGroupState(newFilters, group) === 'off') {
                        newFilters[group] = false;
                        const other =
                            group === 'submarine' ? 'reverse' : 'submarine';
                        if (
                            this.getSwapGroupState(newFilters, other) === 'off'
                        ) {
                            newFilters.swaps = false;
                        }
                    }
                }
            } else {
                const parentStateKey = group;
                const childKey = state as LSPOrderState;
                const isTurningOn = !filters[parentStateKey]?.[childKey];
                newFilters[parentStateKey][childKey] = isTurningOn;

                const parentToggleKey = Object.keys(SERVICES_CONFIG).find(
                    (key) =>
                        SERVICES_CONFIG[key as keyof typeof SERVICES_CONFIG] ===
                        parentStateKey
                );

                if (parentToggleKey) {
                    if (isTurningOn) {
                        newFilters[parentToggleKey] = true;
                    } else {
                        const allChildrenOff = Object.values(
                            newFilters[parentStateKey]
                        ).every((c) => c === false);
                        if (allChildrenOff) newFilters[parentToggleKey] = false;
                    }
                }
            }
        } else {
            const key = path;
            switch (key) {
                case 'services': {
                    // Only the shown services count and change: the switch
                    // shows their state, and the others keep their values
                    const shown = this.getShownServices();
                    const states = this.getServiceStates(filters);
                    const isTurningOn =
                        this.getCombinedState(
                            shown.map((service) => states[service])
                        ) === 'off';

                    if (shown.includes('swaps')) {
                        toggleAllSwapFilters(isTurningOn);
                    }

                    shown
                        .filter((service) => service !== 'swaps')
                        .forEach((serviceKey) => {
                            newFilters[serviceKey] = isTurningOn;
                            const stateKey = SERVICES_CONFIG[serviceKey];
                            newFilters[stateKey] = this.updateAllChildStates(
                                newFilters[stateKey],
                                isTurningOn
                            );
                        });
                    break;
                }

                case 'swaps': {
                    const isTurningOn =
                        this.getServiceStates(filters).swaps === 'off';
                    toggleAllSwapFilters(isTurningOn);
                    break;
                }

                case 'submarine':
                case 'reverse': {
                    const sectionName = key;
                    const isTurningOn =
                        this.getSwapGroupState(filters, sectionName) === 'off';
                    newFilters[sectionName] = isTurningOn;

                    Object.keys(newFilters.swapFilter[sectionName]).forEach(
                        (stateKey) =>
                            (newFilters.swapFilter[sectionName][
                                stateKey as SwapState
                            ] = isTurningOn)
                    );

                    if (isTurningOn) {
                        newFilters.swaps = true;
                    } else {
                        const otherSection =
                            key === 'submarine' ? 'reverse' : 'submarine';
                        if (
                            this.getSwapGroupState(filters, otherSection) ===
                            'off'
                        ) {
                            newFilters.swaps = false;
                        }
                    }
                    break;
                }

                case 'lsps1':
                case 'lsps7': {
                    const childStateKey =
                        SERVICES_CONFIG[key as keyof typeof SERVICES_CONFIG];
                    const childrenStates = Object.values(
                        filters[childStateKey] || {}
                    );
                    const isTurningOn =
                        this.getParentState(childrenStates as boolean[]) ===
                        'off';
                    newFilters[key] = isTurningOn;
                    newFilters[childStateKey] = this.updateAllChildStates(
                        newFilters[childStateKey],
                        isTurningOn
                    );
                    break;
                }

                default: {
                    if (key in newFilters) {
                        newFilters[key] = !filters[key];
                    }
                    break;
                }
            }
        }
        await setFilters(newFilters, locale);
    };

    toggleSection = (
        sectionName: keyof ActivityFilterState['expandedSections'],
        next?: boolean
    ) => {
        this.setState((prevState) => ({
            expandedSections: {
                ...prevState.expandedSections,
                [sectionName]:
                    next !== undefined
                        ? next
                        : !prevState.expandedSections[sectionName]
            }
        }));
    };

    renderSeparator = () => (
        <View
            style={{ height: 0.4, backgroundColor: themeColor('separator') }}
        />
    );

    render() {
        const { navigation, ActivityStore, SwapStore } = this.props;
        const supported = this.getSupported();
        const {
            setStartDate,
            setEndDate,
            workingStartDate,
            workingEndDate,
            expandedSections
        } = this.state;
        const {
            filters,
            setAmountFilter,
            setMaximumAmountFilter,
            setStartDateFilter,
            setEndDateFilter,
            clearStartDateFilter,
            clearEndDateFilter,
            setMemoFilter
        } = ActivityStore;
        const {
            lightning,
            onChain,
            cashu,
            splices,
            swaps,
            lsps1,
            lsps7,
            sent,
            received,
            unpaid,
            inTransit,
            isFailed,
            unconfirmed,
            standardInvoices,
            ampInvoices,
            zeusPay,
            minimumAmount,
            maximumAmount,
            startDate,
            endDate,
            memo,
            keysend,
            circularRebalance
        } = filters;

        const serviceStates = this.getServiceStates(filters);
        const {
            swaps: swapsState,
            lsps1: lsps1State,
            lsps7: lsps7State
        } = serviceStates;
        const servicesState = this.getCombinedState(
            this.getShownServices().map((service) => serviceStates[service])
        );

        const DateFilter = (props: { type: 'startDate' | 'endDate' }) => {
            const date = props.type === 'startDate' ? startDate : endDate;

            return (
                <View
                    style={{
                        flex: 1,
                        flexDirection: 'row',
                        justifyContent: 'flex-end',
                        alignItems: 'center'
                    }}
                >
                    <Text
                        style={{
                            fontFamily: 'Roboto-Regular',
                            color: themeColor('text'),
                            marginRight: 15
                        }}
                    >
                        {date ? DateTimeUtils.formatDate(date) : ''}
                    </Text>
                    <Button
                        onPress={() => {
                            if (props.type === 'startDate') {
                                this.setState({
                                    setStartDate: true,
                                    workingStartDate: startDate
                                        ? startDate
                                        : endDate ?? new Date()
                                });
                            } else {
                                this.setState({
                                    setEndDate: true,
                                    workingEndDate: endDate
                                        ? endDate
                                        : new Date()
                                });
                            }
                        }}
                        buttonStyle={{
                            backgroundColor: themeColor('secondary'),
                            paddingLeft: 15,
                            paddingRight: 15,
                            height: 40,
                            borderRadius: 6
                        }}
                        titleStyle={{
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }}
                        title={
                            date
                                ? localeString('views.ActivityFilter.edit')
                                : localeString('views.ActivityFilter.set')
                        }
                    />
                    {date && (
                        <Button
                            buttonStyle={{
                                backgroundColor: themeColor('error'),
                                marginLeft: 15,
                                height: 40,
                                borderRadius: 6
                            }}
                            icon={{
                                name: 'delete',
                                size: 20,
                                color: themeColor('text')
                            }}
                            onPress={() => {
                                props.type === 'startDate'
                                    ? clearStartDateFilter()
                                    : clearEndDateFilter();
                            }}
                        />
                    )}
                </View>
            );
        };

        const FILTERS = [
            {
                label: localeString('views.ActivityFilter.lightningPayments'),
                value: lightning,
                var: 'lightning',
                type: 'Toggle',
                condition: true
            },
            {
                label: localeString('views.ActivityFilter.onChainPayments'),
                value: onChain,
                var: 'onChain',
                type: 'Toggle',
                condition: supported.onChain
            },
            {
                label: localeString('views.ActivityFilter.cashuPayments'),
                value: cashu,
                var: 'cashu',
                type: 'Toggle',
                condition: supported.cashu
            },
            {
                label: localeString('views.ActivityFilter.splices'),
                value: splices,
                var: 'splices',
                type: 'Toggle',
                condition: supported.splices
            },
            {
                label: localeString('views.ActivityFilter.services'),
                type: 'Services',
                condition: this.getShownServices().length > 0,
                section: 'services',
                children: [
                    {
                        label: localeString('views.Swaps.title'),
                        value: swaps,
                        var: 'swaps',
                        section: 'swaps',
                        condition: supported.swaps,
                        children: [
                            {
                                label: localeString('views.Swaps.submarine'),
                                section: 'submarine',
                                states: SWAP_FILTER_STATES.submarine
                            },
                            {
                                label: localeString('views.Swaps.reverse'),
                                section: 'reverse',
                                states: SWAP_FILTER_STATES.reverse
                            }
                        ]
                    },
                    {
                        label: localeString('views.LSPS1.type'),
                        value: lsps1,
                        var: 'lsps1',
                        section: 'lsps1',
                        condition: supported.lsps1,
                        children: [
                            {
                                label: localeString(
                                    'views.ActivityFilter.swapState.created'
                                ),
                                var: ['lsps1State', LSPOrderState.CREATED],
                                type: 'Toggle'
                            },
                            {
                                label: localeString(
                                    'views.ActivityFilter.lsps1State.completed'
                                ),
                                var: ['lsps1State', LSPOrderState.COMPLETED],
                                type: 'Toggle'
                            },
                            {
                                label: localeString('general.failed'),
                                var: ['lsps1State', LSPOrderState.FAILED],
                                type: 'Toggle'
                            }
                        ]
                    },
                    {
                        label: localeString('views.LSPS7.type'),
                        value: lsps7,
                        var: 'lsps7',
                        section: 'lsps7',
                        condition: supported.lsps7,
                        children: [
                            {
                                label: localeString(
                                    'views.ActivityFilter.swapState.created'
                                ),
                                var: ['lsps7State', LSPOrderState.CREATED],
                                type: 'Toggle'
                            },
                            {
                                label: localeString(
                                    'views.ActivityFilter.lsps1State.completed'
                                ),
                                var: ['lsps7State', LSPOrderState.COMPLETED],
                                type: 'Toggle'
                            },
                            {
                                label: localeString('general.failed'),
                                var: ['lsps7State', LSPOrderState.FAILED],
                                type: 'Toggle'
                            }
                        ]
                    }
                ].filter((child) => child.condition)
            },
            {
                label: localeString('general.sent'),
                value: sent,
                var: 'sent',
                type: 'Toggle',
                condition: true
            },
            {
                label: localeString('general.received'),
                value: received,
                var: 'received',
                type: 'Toggle',
                condition: true
            },
            {
                label: localeString('views.Wallet.Invoices.unpaid'),
                value: unpaid,
                var: 'unpaid',
                type: 'Toggle',
                condition: true
            },
            {
                label: localeString('views.ActivityFilter.inTransit'),
                value: inTransit,
                var: 'inTransit',
                type: 'Toggle',
                // Cashu melts can be in flight on any Cashu-capable backend
                condition:
                    BackendUtils.isLNDBased() ||
                    BackendUtils.supportsCashuWallet()
            },
            {
                label: localeString('views.ActivityFilter.isFailed'),
                value: isFailed,
                var: 'isFailed',
                type: 'Toggle',
                condition: BackendUtils.isLNDBased()
            },
            {
                label: localeString('views.ActivityFilter.standardInvoices'),
                value: standardInvoices,
                var: 'standardInvoices',
                type: 'Toggle',
                condition: supported.standardInvoices
            },
            {
                label: localeString('views.ActivityFilter.ampInvoices'),
                value: ampInvoices,
                var: 'ampInvoices',
                type: 'Toggle',
                condition: supported.ampInvoices
            },
            {
                label: 'ZEUS Pay',
                value: zeusPay,
                var: 'zeusPay',
                type: 'Toggle',
                condition: supported.zeusPay
            },
            {
                label: localeString('views.Channel.keysend'),
                value: keysend,
                var: 'keysend',
                type: 'Toggle',
                condition: supported.keysend
            },
            {
                label: localeString('views.Activity.circularRebalance'),
                value: circularRebalance,
                var: 'circularRebalance',
                type: 'Toggle',
                condition: supported.circularRebalance
            },
            {
                label: localeString('general.unconfirmed'),
                value: unconfirmed,
                var: 'unconfirmed',
                type: 'Toggle',
                condition: supported.unconfirmed
            },
            {
                label: localeString('views.ActivityFilter.minimumAmount'),
                value: minimumAmount,
                type: 'Amount',
                condition: true
            },
            {
                label: localeString('views.ActivityFilter.maximumAmount'),
                value: maximumAmount,
                type: 'Amount',
                condition: true
            },
            {
                label: localeString('views.ActivityFilter.startDate'),
                type: 'StartDate',
                condition: true
            },
            {
                label: localeString('views.ActivityFilter.endDate'),
                type: 'EndDate',
                condition: true
            },
            {
                label: localeString('views.ActivityFilter.memo'),
                value: memo,
                type: 'TextInput',
                condition: true
            }
        ];

        const ClearButton = () => (
            <Icon
                name="delete"
                onPress={async () => await ActivityStore.resetFilters()}
                color={themeColor('text')}
                underlayColor="transparent"
                accessibilityLabel={localeString('general.clearChanges')}
                size={30}
            />
        );

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('views.ActivityFilter.title'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    rightComponent={
                        isEqual(
                            ActivityStore.getEffectiveFilters(),
                            DEFAULT_FILTERS
                        ) ? (
                            <></>
                        ) : (
                            <ClearButton />
                        )
                    }
                    navigation={navigation}
                />
                <KeyboardAvoidingView
                    style={{ flex: 1, backgroundColor: 'transparent' }}
                    behavior={Platform.OS === 'ios' ? 'padding' : undefined}
                >
                    <ScrollView>
                        {FILTERS.map((item, index) => {
                            if (!item.condition) return null;
                            if (item.type === 'Services') {
                                return (
                                    <React.Fragment key={item.label}>
                                        <Accordion
                                            id="activityfilter-services"
                                            title={item.label}
                                            open={expandedSections.services}
                                            onToggle={(next) =>
                                                this.toggleSection(
                                                    'services',
                                                    next
                                                )
                                            }
                                            embedded
                                            renderHeader={(
                                                _isOpen,
                                                isExpanded
                                            ) => (
                                                <ListItem
                                                    containerStyle={{
                                                        borderBottomWidth: 0,
                                                        backgroundColor:
                                                            'transparent'
                                                    }}
                                                >
                                                    <AnimatedRotateWrapper
                                                        isExpanded={isExpanded}
                                                    >
                                                        <CaretDown
                                                            fill={themeColor(
                                                                'text'
                                                            )}
                                                            width={24}
                                                            height={24}
                                                        />
                                                    </AnimatedRotateWrapper>
                                                    <ListItem.Content>
                                                        <ListItem.Title
                                                            style={{
                                                                color: themeColor(
                                                                    'text'
                                                                ),
                                                                fontFamily:
                                                                    'Roboto-Regular'
                                                            }}
                                                        >
                                                            {item.label}
                                                        </ListItem.Title>
                                                    </ListItem.Content>
                                                    <Switch
                                                        value={
                                                            servicesState !==
                                                            'off'
                                                        }
                                                        trackEnabledColor={
                                                            servicesState ===
                                                            'partial'
                                                                ? themeColor(
                                                                      'secondaryText'
                                                                  )
                                                                : themeColor(
                                                                      'highlight'
                                                                  )
                                                        }
                                                        onValueChange={() =>
                                                            this.handleToggle(
                                                                'services'
                                                            )
                                                        }
                                                    />
                                                </ListItem>
                                            )}
                                        >
                                            <View style={{ paddingLeft: 20 }}>
                                                {this.renderSeparator()}
                                                {item.children?.map(
                                                    (child, childIndex) => {
                                                        const isChildExpanded =
                                                            expandedSections[
                                                                child.section as keyof typeof expandedSections
                                                            ];
                                                        const childSwitchState =
                                                            child.var ===
                                                            'swaps'
                                                                ? swapsState
                                                                : child.var ===
                                                                  'lsps1'
                                                                ? lsps1State
                                                                : lsps7State;
                                                        if (
                                                            child.var ===
                                                            'swaps'
                                                        ) {
                                                            return (
                                                                <React.Fragment
                                                                    key={
                                                                        child.var
                                                                    }
                                                                >
                                                                    <Accordion
                                                                        id="activityfilter-swaps"
                                                                        title={
                                                                            child.label
                                                                        }
                                                                        open={
                                                                            expandedSections.swaps
                                                                        }
                                                                        onToggle={(
                                                                            next
                                                                        ) =>
                                                                            this.toggleSection(
                                                                                'swaps',
                                                                                next
                                                                            )
                                                                        }
                                                                        embedded
                                                                        renderHeader={(
                                                                            _isOpen,
                                                                            isExpanded
                                                                        ) => (
                                                                            <ListItem
                                                                                containerStyle={{
                                                                                    borderBottomWidth: 0,
                                                                                    backgroundColor:
                                                                                        'transparent'
                                                                                }}
                                                                            >
                                                                                <AnimatedRotateWrapper
                                                                                    isExpanded={
                                                                                        isExpanded
                                                                                    }
                                                                                >
                                                                                    <CaretDown
                                                                                        fill={themeColor(
                                                                                            'text'
                                                                                        )}
                                                                                        width={
                                                                                            24
                                                                                        }
                                                                                        height={
                                                                                            24
                                                                                        }
                                                                                    />
                                                                                </AnimatedRotateWrapper>
                                                                                <ListItem.Content>
                                                                                    <ListItem.Title
                                                                                        style={{
                                                                                            color: themeColor(
                                                                                                'text'
                                                                                            ),
                                                                                            fontFamily:
                                                                                                'Roboto-Regular'
                                                                                        }}
                                                                                    >
                                                                                        {
                                                                                            child.label
                                                                                        }
                                                                                    </ListItem.Title>
                                                                                </ListItem.Content>
                                                                                <Switch
                                                                                    value={
                                                                                        childSwitchState !==
                                                                                        'off'
                                                                                    }
                                                                                    trackEnabledColor={
                                                                                        childSwitchState ===
                                                                                        'partial'
                                                                                            ? themeColor(
                                                                                                  'secondaryText'
                                                                                              )
                                                                                            : themeColor(
                                                                                                  'highlight'
                                                                                              )
                                                                                    }
                                                                                    onValueChange={() =>
                                                                                        this.handleToggle(
                                                                                            'swaps'
                                                                                        )
                                                                                    }
                                                                                />
                                                                            </ListItem>
                                                                        )}
                                                                    >
                                                                        <View
                                                                            style={{
                                                                                paddingLeft: 20
                                                                            }}
                                                                        >
                                                                            {this.renderSeparator()}
                                                                            {child.children.map(
                                                                                (
                                                                                    subItem: any,
                                                                                    subIndex: number
                                                                                ) => {
                                                                                    const isSubItemExpanded =
                                                                                        expandedSections[
                                                                                            subItem.section as keyof typeof expandedSections
                                                                                        ];
                                                                                    const subItemSwitchState =
                                                                                        this.getParentState(
                                                                                            subItem.states.map(
                                                                                                (
                                                                                                    state: SwapState
                                                                                                ) =>
                                                                                                    filters
                                                                                                        .swapFilter[
                                                                                                        subItem.section as
                                                                                                            | 'submarine'
                                                                                                            | 'reverse'
                                                                                                    ][
                                                                                                        state
                                                                                                    ]
                                                                                            )
                                                                                        );
                                                                                    return (
                                                                                        <React.Fragment
                                                                                            key={
                                                                                                subItem.section
                                                                                            }
                                                                                        >
                                                                                            <Accordion
                                                                                                id={`activityfilter-${subItem.section}`}
                                                                                                title={
                                                                                                    subItem.label
                                                                                                }
                                                                                                open={
                                                                                                    isSubItemExpanded
                                                                                                }
                                                                                                onToggle={(
                                                                                                    next
                                                                                                ) =>
                                                                                                    this.toggleSection(
                                                                                                        subItem.section,
                                                                                                        next
                                                                                                    )
                                                                                                }
                                                                                                embedded
                                                                                                renderHeader={(
                                                                                                    _isOpen,
                                                                                                    isExpanded
                                                                                                ) => (
                                                                                                    <ListItem
                                                                                                        containerStyle={{
                                                                                                            borderBottomWidth: 0,
                                                                                                            backgroundColor:
                                                                                                                'transparent'
                                                                                                        }}
                                                                                                    >
                                                                                                        <AnimatedRotateWrapper
                                                                                                            isExpanded={
                                                                                                                isExpanded
                                                                                                            }
                                                                                                        >
                                                                                                            <CaretDown
                                                                                                                fill={themeColor(
                                                                                                                    'text'
                                                                                                                )}
                                                                                                                width={
                                                                                                                    24
                                                                                                                }
                                                                                                                height={
                                                                                                                    24
                                                                                                                }
                                                                                                            />
                                                                                                        </AnimatedRotateWrapper>
                                                                                                        <ListItem.Content>
                                                                                                            <ListItem.Title
                                                                                                                style={{
                                                                                                                    color: themeColor(
                                                                                                                        'text'
                                                                                                                    )
                                                                                                                }}
                                                                                                            >
                                                                                                                {
                                                                                                                    subItem.label
                                                                                                                }
                                                                                                            </ListItem.Title>
                                                                                                        </ListItem.Content>
                                                                                                        <Switch
                                                                                                            value={
                                                                                                                subItemSwitchState !==
                                                                                                                'off'
                                                                                                            }
                                                                                                            trackEnabledColor={
                                                                                                                subItemSwitchState ===
                                                                                                                'partial'
                                                                                                                    ? themeColor(
                                                                                                                          'secondaryText'
                                                                                                                      )
                                                                                                                    : themeColor(
                                                                                                                          'highlight'
                                                                                                                      )
                                                                                                            }
                                                                                                            onValueChange={() =>
                                                                                                                this.handleToggle(
                                                                                                                    subItem.section
                                                                                                                )
                                                                                                            }
                                                                                                        />
                                                                                                    </ListItem>
                                                                                                )}
                                                                                            >
                                                                                                <View
                                                                                                    style={{
                                                                                                        paddingLeft: 20
                                                                                                    }}
                                                                                                >
                                                                                                    {this.renderSeparator()}
                                                                                                    {subItem.states.map(
                                                                                                        (
                                                                                                            stateEnum: SwapState,
                                                                                                            stateIndex: number
                                                                                                        ) => (
                                                                                                            <React.Fragment
                                                                                                                key={
                                                                                                                    stateEnum
                                                                                                                }
                                                                                                            >
                                                                                                                <ListItem
                                                                                                                    containerStyle={{
                                                                                                                        backgroundColor:
                                                                                                                            'transparent'
                                                                                                                    }}
                                                                                                                >
                                                                                                                    <ListItem.Content>
                                                                                                                        <ListItem.Title
                                                                                                                            style={{
                                                                                                                                color: themeColor(
                                                                                                                                    'text'
                                                                                                                                )
                                                                                                                            }}
                                                                                                                        >
                                                                                                                            {SwapStore.formatStatus(
                                                                                                                                stateEnum
                                                                                                                            )}
                                                                                                                        </ListItem.Title>
                                                                                                                    </ListItem.Content>
                                                                                                                    <Switch
                                                                                                                        value={
                                                                                                                            filters
                                                                                                                                .swapFilter[
                                                                                                                                subItem.section as
                                                                                                                                    | 'submarine'
                                                                                                                                    | 'reverse'
                                                                                                                            ][
                                                                                                                                stateEnum
                                                                                                                            ] ||
                                                                                                                            false
                                                                                                                        }
                                                                                                                        onValueChange={() =>
                                                                                                                            this.handleToggle(
                                                                                                                                [
                                                                                                                                    subItem.section,
                                                                                                                                    stateEnum
                                                                                                                                ]
                                                                                                                            )
                                                                                                                        }
                                                                                                                    />
                                                                                                                </ListItem>
                                                                                                                {stateIndex <
                                                                                                                    subItem
                                                                                                                        .states
                                                                                                                        .length -
                                                                                                                        1 &&
                                                                                                                    this.renderSeparator()}
                                                                                                            </React.Fragment>
                                                                                                        )
                                                                                                    )}
                                                                                                </View>
                                                                                            </Accordion>
                                                                                            {subIndex <
                                                                                                child
                                                                                                    .children
                                                                                                    .length -
                                                                                                    1 &&
                                                                                                this.renderSeparator()}
                                                                                        </React.Fragment>
                                                                                    );
                                                                                }
                                                                            )}
                                                                        </View>
                                                                    </Accordion>
                                                                    {childIndex <
                                                                        item
                                                                            .children
                                                                            .length -
                                                                            1 &&
                                                                        this.renderSeparator()}
                                                                </React.Fragment>
                                                            );
                                                        }

                                                        return (
                                                            <React.Fragment
                                                                key={child.var}
                                                            >
                                                                <Accordion
                                                                    id={`activityfilter-${child.section}`}
                                                                    title={
                                                                        child.label
                                                                    }
                                                                    open={
                                                                        isChildExpanded
                                                                    }
                                                                    onToggle={(
                                                                        next
                                                                    ) =>
                                                                        this.toggleSection(
                                                                            child.section as any,
                                                                            next
                                                                        )
                                                                    }
                                                                    embedded
                                                                    renderHeader={(
                                                                        _isOpen,
                                                                        isExpanded
                                                                    ) => (
                                                                        <ListItem
                                                                            containerStyle={{
                                                                                borderBottomWidth: 0,
                                                                                backgroundColor:
                                                                                    'transparent'
                                                                            }}
                                                                        >
                                                                            <AnimatedRotateWrapper
                                                                                isExpanded={
                                                                                    isExpanded
                                                                                }
                                                                            >
                                                                                <CaretDown
                                                                                    fill={themeColor(
                                                                                        'text'
                                                                                    )}
                                                                                    width={
                                                                                        24
                                                                                    }
                                                                                    height={
                                                                                        24
                                                                                    }
                                                                                />
                                                                            </AnimatedRotateWrapper>
                                                                            <ListItem.Content>
                                                                                <ListItem.Title
                                                                                    style={{
                                                                                        color: themeColor(
                                                                                            'text'
                                                                                        ),
                                                                                        fontFamily:
                                                                                            'Roboto-Regular'
                                                                                    }}
                                                                                >
                                                                                    {
                                                                                        child.label
                                                                                    }
                                                                                </ListItem.Title>
                                                                            </ListItem.Content>

                                                                            <Switch
                                                                                value={
                                                                                    childSwitchState !==
                                                                                    'off'
                                                                                }
                                                                                trackEnabledColor={
                                                                                    childSwitchState ===
                                                                                    'partial'
                                                                                        ? themeColor(
                                                                                              'secondaryText'
                                                                                          )
                                                                                        : themeColor(
                                                                                              'highlight'
                                                                                          )
                                                                                }
                                                                                onValueChange={() =>
                                                                                    this.handleToggle(
                                                                                        child.var as string
                                                                                    )
                                                                                }
                                                                            />
                                                                        </ListItem>
                                                                    )}
                                                                >
                                                                    <View
                                                                        style={{
                                                                            paddingLeft: 20
                                                                        }}
                                                                    >
                                                                        {this.renderSeparator()}
                                                                        {child.children.map(
                                                                            (
                                                                                grandchild,
                                                                                grandchildIndex
                                                                            ) => (
                                                                                <React.Fragment
                                                                                    key={(
                                                                                        grandchild as any
                                                                                    ).var.join(
                                                                                        '-'
                                                                                    )}
                                                                                >
                                                                                    <ListItem
                                                                                        key={(
                                                                                            grandchild as any
                                                                                        ).var.join(
                                                                                            '-'
                                                                                        )}
                                                                                        containerStyle={{
                                                                                            backgroundColor:
                                                                                                'transparent'
                                                                                        }}
                                                                                    >
                                                                                        <ListItem.Content>
                                                                                            <ListItem.Title
                                                                                                style={{
                                                                                                    color: themeColor(
                                                                                                        'text'
                                                                                                    )
                                                                                                }}
                                                                                            >
                                                                                                {
                                                                                                    grandchild.label
                                                                                                }
                                                                                            </ListItem.Title>
                                                                                        </ListItem.Content>

                                                                                        <Switch
                                                                                            value={
                                                                                                filters[
                                                                                                    (
                                                                                                        grandchild as any
                                                                                                    )
                                                                                                        .var[0]
                                                                                                ]?.[
                                                                                                    (
                                                                                                        grandchild as any
                                                                                                    )
                                                                                                        .var[1]
                                                                                                ] ||
                                                                                                false
                                                                                            }
                                                                                            onValueChange={() =>
                                                                                                this.handleToggle(
                                                                                                    (
                                                                                                        grandchild as any
                                                                                                    )
                                                                                                        .var
                                                                                                )
                                                                                            }
                                                                                        />
                                                                                    </ListItem>
                                                                                    {grandchildIndex <
                                                                                        child
                                                                                            .children
                                                                                            .length -
                                                                                            1 &&
                                                                                        this.renderSeparator()}
                                                                                </React.Fragment>
                                                                            )
                                                                        )}
                                                                    </View>
                                                                </Accordion>
                                                                {childIndex <
                                                                    item
                                                                        .children
                                                                        .length -
                                                                        1 &&
                                                                    this.renderSeparator()}
                                                            </React.Fragment>
                                                        );
                                                    }
                                                )}
                                            </View>
                                        </Accordion>
                                        {this.renderSeparator()}
                                    </React.Fragment>
                                );
                            }

                            return (
                                <React.Fragment key={index}>
                                    <ListItem
                                        containerStyle={{
                                            borderBottomWidth: 0,
                                            backgroundColor: 'transparent',
                                            // ListItem adds a pad spacer after
                                            // every child but the last (false
                                            // ones count), so the controls are
                                            // one fragment and the right inset
                                            // comes from here instead.
                                            paddingRight: 16
                                        }}
                                    >
                                        <ListItem.Content>
                                            <ListItem.Title
                                                style={{
                                                    color: themeColor('text'),
                                                    fontFamily: 'Roboto-Regular'
                                                }}
                                            >
                                                {item.label}
                                            </ListItem.Title>
                                        </ListItem.Content>
                                        <>
                                            {item.type === 'Toggle' && (
                                                <Switch
                                                    value={item.value}
                                                    onValueChange={() =>
                                                        this.handleToggle(
                                                            item.var as string
                                                        )
                                                    }
                                                />
                                            )}
                                            {item.type === 'Amount' && (
                                                <View style={{ flex: 1 }}>
                                                    <TextInput
                                                        keyboardType="numeric"
                                                        placeholder={
                                                            item.label ===
                                                            localeString(
                                                                'views.ActivityFilter.minimumAmount'
                                                            )
                                                                ? '0'
                                                                : localeString(
                                                                      'views.ActivityFilter.maximumAmountPlaceHolder'
                                                                  )
                                                        }
                                                        value={
                                                            item.value ===
                                                                undefined ||
                                                            item.value === 0
                                                                ? ''
                                                                : String(
                                                                      item.value
                                                                  )
                                                        }
                                                        onChangeText={(
                                                            text: string
                                                        ) => {
                                                            const newAmount =
                                                                text.trim() ===
                                                                    '' &&
                                                                item.label ===
                                                                    localeString(
                                                                        'views.ActivityFilter.minimumAmount'
                                                                    )
                                                                    ? 0
                                                                    : text.trim() ===
                                                                          '' &&
                                                                      item.label ===
                                                                          localeString(
                                                                              'views.ActivityFilter.maximumAmount'
                                                                          )
                                                                    ? undefined
                                                                    : text.trim() !==
                                                                      ''
                                                                    ? !isNaN(
                                                                          Number(
                                                                              text
                                                                          )
                                                                      )
                                                                        ? Number(
                                                                              text
                                                                          )
                                                                        : 0
                                                                    : 0;

                                                            if (
                                                                item.label ===
                                                                localeString(
                                                                    'views.ActivityFilter.minimumAmount'
                                                                )
                                                            ) {
                                                                setAmountFilter(
                                                                    newAmount
                                                                );
                                                            } else if (
                                                                item.label ===
                                                                localeString(
                                                                    'views.ActivityFilter.maximumAmount'
                                                                )
                                                            ) {
                                                                setMaximumAmountFilter(
                                                                    newAmount
                                                                );
                                                            }
                                                        }}
                                                        style={{
                                                            marginBottom: 0,
                                                            top: 0
                                                        }}
                                                    />
                                                </View>
                                            )}
                                            {item.type === 'TextInput' && (
                                                <View style={{ flex: 1 }}>
                                                    <TextInput
                                                        placeholder={localeString(
                                                            'views.ActivityFilter.memoPlaceHolder'
                                                        )}
                                                        value={item.value}
                                                        onChangeText={async (
                                                            text: string
                                                        ) => {
                                                            const newMemo =
                                                                text;
                                                            const newFilters = {
                                                                ...filters
                                                            };
                                                            newFilters.memo =
                                                                newMemo;
                                                            setMemoFilter(
                                                                newFilters.memo
                                                            );
                                                        }}
                                                        style={{
                                                            marginBottom: 0,
                                                            top: 0
                                                        }}
                                                    />
                                                </View>
                                            )}
                                            {item.type === 'StartDate' && (
                                                <DateFilter type="startDate" />
                                            )}
                                            {item.type === 'EndDate' && (
                                                <DateFilter type="endDate" />
                                            )}
                                        </>
                                    </ListItem>
                                    {index < FILTERS.length - 1 &&
                                        this.renderSeparator()}
                                </React.Fragment>
                            );
                        })}
                    </ScrollView>

                    {(setStartDate || setEndDate) && Platform.OS === 'android' && (
                        <DateTimePicker
                            value={
                                setStartDate ? workingStartDate : workingEndDate
                            }
                            mode="date"
                            display="default"
                            minimumDate={
                                setStartDate
                                    ? undefined
                                    : startDate
                                    ? startDate
                                    : undefined
                            }
                            maximumDate={
                                setStartDate
                                    ? endDate
                                        ? endDate
                                        : new Date()
                                    : new Date()
                            }
                            onChange={(event, date) => {
                                if (event.type === 'dismissed') {
                                    this.setState({
                                        setStartDate: false,
                                        setEndDate: false
                                    });
                                    return;
                                }
                                if (date) {
                                    if (setStartDate) {
                                        this.setState({
                                            workingStartDate: date,
                                            setStartDate: false
                                        });
                                        setStartDateFilter(date);
                                    } else {
                                        this.setState({
                                            workingEndDate: date,
                                            setEndDate: false
                                        });
                                        setEndDateFilter(date);
                                    }
                                }
                            }}
                        />
                    )}

                    {(setStartDate || setEndDate) && Platform.OS === 'ios' && (
                        <Modal
                            transparent
                            animationType="slide"
                            visible={setStartDate || setEndDate}
                            onRequestClose={() =>
                                this.setState({
                                    setStartDate: false,
                                    setEndDate: false
                                })
                            }
                        >
                            <View
                                style={{
                                    flex: 1,
                                    justifyContent: 'flex-end',
                                    backgroundColor: 'rgba(0,0,0,0.5)'
                                }}
                            >
                                <View
                                    style={{
                                        backgroundColor:
                                            themeColor('background'),
                                        borderTopLeftRadius: 20,
                                        borderTopRightRadius: 20,
                                        padding: 20
                                    }}
                                >
                                    <View
                                        style={{
                                            flexDirection: 'row',
                                            justifyContent: 'space-between',
                                            marginBottom: 10
                                        }}
                                    >
                                        <TouchableOpacity
                                            onPress={() =>
                                                this.setState({
                                                    setStartDate: false,
                                                    setEndDate: false
                                                })
                                            }
                                        >
                                            <Text
                                                style={{
                                                    color: themeColor('text'),
                                                    fontSize: 16,
                                                    fontFamily: 'Roboto-Regular'
                                                }}
                                            >
                                                {localeString('general.cancel')}
                                            </Text>
                                        </TouchableOpacity>
                                        <Text
                                            style={{
                                                color: themeColor('text'),
                                                fontSize: 16,
                                                fontFamily: 'Roboto-Medium'
                                            }}
                                        >
                                            {setStartDate
                                                ? localeString(
                                                      'views.ActivityFilter.startDate'
                                                  )
                                                : localeString(
                                                      'views.ActivityFilter.endDate'
                                                  )}
                                        </Text>
                                        <TouchableOpacity
                                            onPress={() => {
                                                if (setStartDate) {
                                                    setStartDateFilter(
                                                        workingStartDate
                                                    );
                                                    this.setState({
                                                        setStartDate: false
                                                    });
                                                } else {
                                                    setEndDateFilter(
                                                        workingEndDate
                                                    );
                                                    this.setState({
                                                        setEndDate: false
                                                    });
                                                }
                                            }}
                                        >
                                            <Text
                                                style={{
                                                    color: themeColor(
                                                        'highlight'
                                                    ),
                                                    fontSize: 16,
                                                    fontFamily: 'Roboto-Medium'
                                                }}
                                            >
                                                {localeString(
                                                    'views.ActivityFilter.set'
                                                )}
                                            </Text>
                                        </TouchableOpacity>
                                    </View>
                                    <DateTimePicker
                                        value={
                                            setStartDate
                                                ? workingStartDate
                                                : workingEndDate
                                        }
                                        mode="date"
                                        display="spinner"
                                        textColor={themeColor('text')}
                                        minimumDate={
                                            setStartDate
                                                ? undefined
                                                : startDate
                                                ? startDate
                                                : undefined
                                        }
                                        maximumDate={
                                            setStartDate
                                                ? endDate
                                                    ? endDate
                                                    : new Date()
                                                : new Date()
                                        }
                                        onChange={(_, date) => {
                                            if (date) {
                                                if (setStartDate) {
                                                    this.setState({
                                                        workingStartDate: date
                                                    });
                                                } else {
                                                    this.setState({
                                                        workingEndDate: date
                                                    });
                                                }
                                            }
                                        }}
                                    />
                                </View>
                            </View>
                        </Modal>
                    )}
                </KeyboardAvoidingView>
            </Screen>
        );
    }
}
