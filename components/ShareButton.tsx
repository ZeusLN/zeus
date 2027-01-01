import * as React from 'react';
import { Platform, TouchableOpacity, ViewStyle } from 'react-native';

import QRCode from 'react-native-qrcode-svg';
import { captureRef } from 'react-native-view-shot';
import Share from 'react-native-share';
import { Icon } from '@rneui/themed';

import Button from '../components/Button';

import { duringShareSheet } from '../utils/BackgroundLockUtils';
import { localeString } from '../utils/LocaleUtils';
import { sleep } from '../utils/SleepUtils';
import { themeColor } from '../utils/ThemeUtils';

import { modalStore } from '../stores/Stores';

type QRCodeElement = React.ElementRef<typeof QRCode>;

interface ShareButtonProps {
    value: string;
    qrRef: React.RefObject<QRCodeElement> | null;
    title?: string;
    icon?: any;
    noUppercase?: boolean;
    iconOnly?: boolean;
    onPress: () => Promise<void>;
    onShareComplete?: () => void;
    onShareGiftLink?: () => void;
    hideShareQR?: boolean;
    iconContainerStyle?: ViewStyle;
}

export default class ShareButton extends React.Component<ShareButtonProps> {
    handlePress = async () => {
        if (!this.props.hideShareQR) {
            await this.props.onPress();
        }
        const { onShareGiftLink, hideShareQR } = this.props;
        const shareGiftLink = onShareGiftLink ? this.shareGiftLink : undefined;
        if (hideShareQR) {
            if (shareGiftLink) {
                modalStore.toggleShareModal({
                    onShareText: this.shareText,
                    onShareGiftLink: shareGiftLink
                });
            } else {
                await this.shareText();
            }
            return;
        }
        modalStore.toggleShareModal({
            onShareQR: this.shareQR,
            onShareText: this.shareText,
            onShareGiftLink: shareGiftLink
        });
    };

    shareGiftLink = () => this.props.onShareGiftLink?.();

    shareQR = async () => {
        try {
            if (this.props.hideShareQR || !this.props.qrRef?.current) return;

            const { value } = this.props;
            const qrTarget = this.props.qrRef.current;
            const isStale = () =>
                this.props.hideShareQR ||
                this.props.value !== value ||
                this.props.qrRef?.current !== qrTarget;

            if (Platform.OS === 'ios') await sleep(500);
            if (isStale()) return;

            const base64Data = await captureRef(qrTarget, {
                format: 'png',
                quality: 1
            });
            if (isStale()) return;

            await duringShareSheet(() =>
                Share.open({
                    message: value,
                    url: base64Data
                })
            );
        } catch (error) {
            // Share API throws error when share sheet closes, regardless of success
            console.log('Error in shareContent:', error);
        } finally {
            this.props.onShareComplete?.();
        }
    };

    shareText = async () => {
        const { value, onShareComplete } = this.props;
        try {
            await duringShareSheet(() =>
                Share.open({
                    message: value
                })
            );
        } catch (error) {
            // Share API throws error when share sheet closes, regardless of success
            console.log('Error in shareContent:', error);
        } finally {
            onShareComplete?.();
        }
    };

    render() {
        const { title, icon, noUppercase, iconOnly, iconContainerStyle } =
            this.props;

        if (iconOnly) {
            return (
                <TouchableOpacity
                    // "padding: 5" leads to a larger area where users can click on
                    // "iconContainerStyle" allows contextual spacing (marginRight)
                    // when used alongside ShareButton
                    style={[{ padding: 5 }, iconContainerStyle]}
                    onPress={this.handlePress}
                >
                    <Icon
                        name={'share'}
                        size={27}
                        color={themeColor('secondaryText')}
                    />
                </TouchableOpacity>
            );
        }

        return (
            <Button
                title={title || localeString('general.share')}
                icon={
                    icon
                        ? icon
                        : {
                              name: 'share',
                              size: 25
                          }
                }
                containerStyle={{
                    marginTop: 10,
                    marginBottom: Platform.OS === 'android' ? 0 : 20
                }}
                onPress={this.handlePress}
                secondary
                noUppercase={noUppercase}
            />
        );
    }
}
