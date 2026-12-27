const mockPlay = jest.fn();

jest.mock('lottie-react-native', () => {
    const React = require('react');
    return React.forwardRef((props: any, ref: any) => {
        React.useImperativeHandle(ref, () => ({ play: mockPlay }));
        return React.createElement('LottieView', props);
    });
});
jest.mock('../assets/images/SVG/ErrorIcon.svg', () => 'ErrorIcon');

import * as React from 'react';
import { AccessibilityInfo, Dimensions } from 'react-native';
import { render, screen, waitFor } from '@testing-library/react-native';
import ErrorAnimation from './ErrorAnimation';

const ofType = (type: string) =>
    screen.container.queryAll((node) => node.type === type);

describe('ErrorAnimation', () => {
    beforeEach(() => {
        mockPlay.mockClear();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('plays a non-looping Lottie animation bounded by width and height', async () => {
        jest.spyOn(
            AccessibilityInfo,
            'isReduceMotionEnabled'
        ).mockResolvedValue(false);

        await render(<ErrorAnimation />);

        await waitFor(() => {
            expect(mockPlay).toHaveBeenCalledTimes(1);
        });
        const lotties = ofType('LottieView');
        const { width, height } = Dimensions.get('window');
        const expected = Math.min(width * 0.4, height * 0.2);
        expect(lotties).toHaveLength(1);
        expect(lotties[0].props.loop).toBe(false);
        expect(lotties[0].props.style).toEqual({
            width: expected,
            height: expected
        });
    });

    it('renders the static ErrorIcon when reduce motion is enabled', async () => {
        jest.spyOn(
            AccessibilityInfo,
            'isReduceMotionEnabled'
        ).mockResolvedValue(true);

        await render(<ErrorAnimation size={120} />);

        await waitFor(() => {
            expect(ofType('ErrorIcon')).toHaveLength(1);
        });
        expect(ofType('LottieView')).toHaveLength(0);
        expect(ofType('ErrorIcon')[0].props).toMatchObject({
            width: 120,
            height: 120
        });
        expect(mockPlay).not.toHaveBeenCalled();
    });
});
