jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({ Icon: 'Icon', Divider: 'Divider' }));
jest.mock('../../utils/AddressUtils', () => ({}));
jest.mock('../../utils/ActionUtils', () => ({ confirmAction: jest.fn() }));
jest.mock('../../utils/PhotoUtils', () => ({ getPhoto: jest.fn() }));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: () => '#000',
    placeholderColor: () => '#000'
}));
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (s: string) => s
}));
jest.mock('../../stores/ContactStore', () => ({}));
jest.mock('../../components/Button', () => 'Button');
jest.mock('../../components/Modal', () => 'Modal');
jest.mock('../../components/Screen', () => 'Screen');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/layout/Row', () => ({ Row: 'Row' }));
jest.mock('../../assets/images/SVG/Lightning Bolt.svg', () => 'Svg');
jest.mock('../../assets/images/SVG/BitcoinIcon.svg', () => 'Svg');
jest.mock('../../assets/images/SVG/Key Security.svg', () => 'Svg');
jest.mock('../../assets/images/SVG/Nostrich.svg', () => 'Svg');
jest.mock('../../assets/images/SVG/Add.svg', () => 'Svg');
jest.mock('../../assets/images/SVG/Scan.svg', () => 'Svg');
jest.mock('../../assets/images/SVG/Star.svg', () => 'Svg');
jest.mock('../../assets/images/SVG/Ecash.svg', () => 'Svg');

// Records whether the picker ran inside duringSystemDialog
let mockInsideDialog = false;
const mockPickerCalls: boolean[] = [];
let mockPickerResponse: any;
let mockPickerImpl: (() => Promise<any>) | undefined;
jest.mock('react-native-image-picker', () => ({
    launchImageLibrary: jest.fn(async () => {
        mockPickerCalls.push(mockInsideDialog);
        if (mockPickerImpl) return mockPickerImpl();
        return mockPickerResponse;
    })
}));
jest.mock('../../utils/BackgroundLockUtils', () => ({
    duringSystemDialog: async (task: () => Promise<any>) => {
        mockInsideDialog = true;
        try {
            return await task();
        } finally {
            mockInsideDialog = false;
        }
    }
}));

import RNFS from 'react-native-fs';
import AddContact from './AddContact';

const createView = () => {
    const view = new AddContact({
        navigation: {},
        route: { params: {} }
    } as any);
    view.setState = jest.fn() as any;
    return view;
};

describe('AddContact selectPhoto', () => {
    beforeEach(() => {
        mockPickerCalls.length = 0;
        mockPickerImpl = undefined;
        (RNFS.writeFile as jest.Mock).mockClear();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('opens the photo picker with the background lock suppressed and saves the photo', async () => {
        mockPickerResponse = { assets: [{ base64: 'aGVsbG8=' }] };
        jest.spyOn(Date.prototype, 'getTime').mockReturnValue(1700000000000);
        const view = createView();

        await view.selectPhoto();

        expect(mockPickerCalls).toEqual([true]);
        expect(RNFS.writeFile).toHaveBeenCalledWith(
            '/docs/photo_1700000000000.png',
            'aGVsbG8=',
            'base64'
        );
        expect(view.setState).toHaveBeenCalledWith({
            photo: 'rnfs://photo_1700000000000.png'
        });
    });

    it('changes nothing when the picker is canceled', async () => {
        mockPickerResponse = { didCancel: true };
        const view = createView();

        await view.selectPhoto();

        expect(mockPickerCalls).toEqual([true]);
        expect(RNFS.writeFile).not.toHaveBeenCalled();
        expect(view.setState).not.toHaveBeenCalled();
    });

    it.each([
        ['an error response without assets', { errorCode: 'permission' }],
        ['an empty assets array', { assets: [] }]
    ])('changes nothing on %s', async (_, response) => {
        mockPickerResponse = response;
        const view = createView();

        await view.selectPhoto();

        expect(mockPickerCalls).toEqual([true]);
        expect(RNFS.writeFile).not.toHaveBeenCalled();
        expect(view.setState).not.toHaveBeenCalled();
    });

    it('ignores repeated launches while a photo selection is in progress and allows another afterward', async () => {
        let resolveFirst!: (value: any) => void;
        mockPickerImpl = () =>
            new Promise((resolve) => {
                resolveFirst = resolve;
            });
        const view = createView();

        const first = view.selectPhoto();
        const second = view.selectPhoto();

        expect(mockPickerCalls).toEqual([true]);

        resolveFirst({ didCancel: true });
        await Promise.all([first, second]);

        mockPickerImpl = undefined;
        mockPickerResponse = { didCancel: true };
        await view.selectPhoto();

        expect(mockPickerCalls).toEqual([true, true]);
    });
});
