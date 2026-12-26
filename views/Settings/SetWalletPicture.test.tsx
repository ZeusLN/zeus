jest.mock('../../utils/PhotoUtils', () => ({
    getPhoto: jest.fn(),
    getPresetImage: jest.fn(),
    getPresetNames: () => []
}));
jest.mock('../../utils/ThemeUtils', () => ({ themeColor: () => '#000' }));
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (s: string) => s
}));
jest.mock('../../components/Screen', () => 'Screen');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/Button', () => 'Button');
jest.mock('../../assets/images/SVG/Add.svg', () => 'AddIcon');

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
import SetWalletPicture from './SetWalletPicture';

const createView = () => {
    const view = new SetWalletPicture({
        navigation: {} as any,
        route: { params: {} } as any
    });
    view.setState = jest.fn() as any;
    return view;
};

describe('SetWalletPicture selectPhoto', () => {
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
