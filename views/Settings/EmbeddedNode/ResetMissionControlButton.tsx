import * as React from 'react';
import { StyleProp, Text, View, ViewStyle } from 'react-native';

import Button from '../../../components/Button';

import { localeString } from '../../../utils/LocaleUtils';
import { themeColor } from '../../../utils/ThemeUtils';

import { resetMissionControl } from '../../../lndmobile';

interface ResetMissionControlButtonProps {
    buttonContainerStyle?: StyleProp<ViewStyle>;
    errorContainerStyle?: StyleProp<ViewStyle>;
    subtitleContainerStyle?: StyleProp<ViewStyle>;
    onLoadingChange?: (loading: boolean) => void;
}

export default function ResetMissionControlButton({
    buttonContainerStyle = { margin: 10 },
    errorContainerStyle = { margin: 10, marginTop: 5 },
    subtitleContainerStyle,
    onLoadingChange
}: ResetMissionControlButtonProps) {
    const [loading, setLoading] = React.useState(false);
    const [success, setSuccess] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const timerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(
        undefined
    );
    const isMountedRef = React.useRef(true);

    React.useEffect(() => {
        isMountedRef.current = true;
        return () => {
            isMountedRef.current = false;
            clearTimeout(timerRef.current);
        };
    }, []);

    const handlePress = async () => {
        clearTimeout(timerRef.current);
        setLoading(true);
        onLoadingChange?.(true);
        setSuccess(false);
        setError(null);

        try {
            await resetMissionControl();
            if (!isMountedRef.current) {
                return;
            }
            setLoading(false);
            onLoadingChange?.(false);
            setSuccess(true);

            timerRef.current = setTimeout(() => {
                if (isMountedRef.current) {
                    setSuccess(false);
                }
            }, 5000);
        } catch (e: any) {
            console.log('Error on resetMissionControl:', e);
            if (!isMountedRef.current) {
                return;
            }
            setLoading(false);
            onLoadingChange?.(false);
            setError(e?.message || localeString('general.error'));
        }
    };

    return (
        <>
            <View style={buttonContainerStyle}>
                <Button
                    title={
                        loading
                            ? localeString('general.loading')
                            : success
                            ? localeString('general.success')
                            : localeString(
                                  'views.Settings.EmbeddedNode.resetMissionControl'
                              )
                    }
                    disabled={loading}
                    onPress={handlePress}
                />
            </View>
            {error && (
                <View style={errorContainerStyle}>
                    <Text
                        style={{
                            color: themeColor('error')
                        }}
                    >
                        {error}
                    </Text>
                </View>
            )}
            <View
                style={
                    subtitleContainerStyle ?? {
                        margin: 10,
                        marginTop: error ? 5 : 10
                    }
                }
            >
                <Text
                    style={{
                        color: themeColor('secondaryText')
                    }}
                >
                    {localeString(
                        'views.Settings.EmbeddedNode.resetMissionControl.subtitle'
                    )}
                </Text>
            </View>
        </>
    );
}
