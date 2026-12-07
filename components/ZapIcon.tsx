import * as React from 'react';
import { Platform, View, useWindowDimensions } from 'react-native';

import NostrichIcon from '../assets/images/SVG/Nostrich.svg';

import { themeColor } from '../utils/ThemeUtils';

const ICON_SIZE = 14;
// ListItem.Subtitle font size in @rneui/base
const SUBTITLE_FONT_SIZE = Platform.OS === 'ios' ? 15 : 14;
// Height of Roboto capitals, in em
const CAP_HEIGHT_EM = 0.711;

// For use inside a ListItem.Subtitle. A view inside a Text sits on the
// baseline, so a 14 high icon rises above the capitals. This box is as tall
// as the capitals and the icon is centered in it, so the icon's center is
// theirs. The text grows with the system font scale, so the box does too.
export default function ZapIcon() {
    const { fontScale } = useWindowDimensions();
    return (
        <View
            style={{
                width: ICON_SIZE,
                height: Math.round(
                    SUBTITLE_FONT_SIZE * CAP_HEIGHT_EM * fontScale
                ),
                justifyContent: 'center'
            }}
        >
            <NostrichIcon
                fill={themeColor('secondaryText')}
                width={ICON_SIZE}
                height={ICON_SIZE}
            />
        </View>
    );
}
