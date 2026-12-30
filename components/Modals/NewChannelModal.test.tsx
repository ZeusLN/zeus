jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../ModalBox', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/Text', () => {
    const { Text } = require('react-native');
    return Text;
});
jest.mock('../../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        supportsFlowLSP: jest.fn(() => true),
        supportsLSPS1native: jest.fn(() => true),
        supportsLSPScustomMessage: jest.fn(() => false),
        supportsLSPS1rest: jest.fn(() => false)
    }
}));
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (
        key: string,
        substitutions?: Record<string, string | number>
    ) =>
        substitutions ? `${key} ${Object.values(substitutions).join(' ')}` : key
}));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../../utils/UrlUtils', () => ({
    __esModule: true,
    default: { goToUrl: jest.fn() }
}));
jest.mock('../../NavigationService', () => ({
    __esModule: true,
    default: { navigate: jest.fn() }
}));
jest.mock('../../assets/images/SVG/Info.svg', () => 'InfoIcon');
jest.mock('../../assets/images/SVG/Olympus.svg', () => 'OlympusIcon');
jest.mock('../../assets/images/SVG/OnChain.svg', () => 'OnChainIcon');

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

import NewChannelModal from './NewChannelModal';

const makeProps = () => ({
    ModalStore: {
        showNewChannelModal: true,
        toggleNewChannelModal: jest.fn(),
        closeVisibleModalDialog: jest.fn(),
        toggleInfoModal: jest.fn()
    } as any,
    NodeInfoStore: {
        flowLspNotConfigured: jest.fn(() => ({
            flowLspNotConfigured: false
        }))
    } as any
});

describe('NewChannelModal', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('renders Info SVG icons instead of Unicode U+24D8 for all channel options', async () => {
        const props = makeProps();
        await render(<NewChannelModal {...props} />);

        expect(screen.queryByText(/ⓘ/)).toBeNull();

        const infoIcons = screen.container.queryAll(
            (n: any) => n.type === 'InfoIcon'
        );
        expect(infoIcons).toHaveLength(3);
        infoIcons.forEach((icon: any) => {
            expect(icon.props).toMatchObject({
                width: 24,
                height: 24,
                color: 'theme:text'
            });
        });
    });

    it('provides distinct localized accessibility labels for each channel info button', async () => {
        const props = makeProps();
        await render(<NewChannelModal {...props} />);

        const jitButton = screen.getByRole('button', {
            name: 'components.NewChannelModal.infoAccessibilityLabel components.NewChannelModal.jit'
        });
        const lsps1Button = screen.getByRole('button', {
            name: 'components.NewChannelModal.infoAccessibilityLabel components.NewChannelModal.lsps1'
        });
        const onchainButton = screen.getByRole('button', {
            name: 'components.NewChannelModal.infoAccessibilityLabel components.NewChannelModal.onchain'
        });

        await fireEvent.press(jitButton);
        expect(props.ModalStore.closeVisibleModalDialog).toHaveBeenCalledTimes(
            1
        );
        expect(props.ModalStore.toggleInfoModal).toHaveBeenCalledWith(
            expect.objectContaining({
                title: 'components.NewChannelModal.jit'
            })
        );

        await fireEvent.press(lsps1Button);
        expect(props.ModalStore.toggleInfoModal).toHaveBeenCalledWith(
            expect.objectContaining({
                title: 'components.NewChannelModal.lsps1'
            })
        );

        await fireEvent.press(onchainButton);
        expect(props.ModalStore.toggleInfoModal).toHaveBeenCalledWith(
            expect.objectContaining({
                title: 'components.NewChannelModal.onchain'
            })
        );
    });
});
