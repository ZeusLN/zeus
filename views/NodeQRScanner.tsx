import * as React from 'react';
import { Alert } from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';

import QRCodeScanner from './../components/QRCodeScanner';

import NodeUriUtils from './../utils/NodeUriUtils';
import { localeString } from './../utils/LocaleUtils';

interface NodeQRProps {
    navigation: NativeStackNavigationProp<any, any>;
    route?: RouteProp<
        { NodeQRCodeScanner: { mode?: 'watchtower' } | undefined },
        'NodeQRCodeScanner'
    >;
}

function NodeQRScanner(props: NodeQRProps) {
    const { navigation, route } = props;
    const isProcessing = React.useRef(false);

    const handleNodeScanned = (data: string) => {
        if (isProcessing.current) return;
        isProcessing.current = true;

        // Hand the raw scan back to Add Watchtower, which validates it like
        // manual entry and leaves submission to the user. It must not reach
        // handleAnything, which routes node URIs to OpenChannel.
        if (route?.params?.mode === 'watchtower') {
            navigation.popTo('AddWatchtower', { scannedUri: data });
            return;
        }

        if (NodeUriUtils.isValidNodeUri(data)) {
            const { pubkey, host } = NodeUriUtils.processNodeUri(data);
            navigation.popTo('OpenChannel', {
                node_pubkey_string: pubkey,
                host
            });
        } else {
            isProcessing.current = false;
            Alert.alert(
                localeString('general.error'),
                localeString('views.NodeQRScanner.error'),
                [{ text: localeString('general.ok'), onPress: () => void 0 }],
                { cancelable: false }
            );

            navigation.goBack();
        }
    };

    return (
        <QRCodeScanner
            handleQRScanned={handleNodeScanned}
            goBack={() => navigation.goBack()}
            navigation={navigation}
        />
    );
}

export default NodeQRScanner;
