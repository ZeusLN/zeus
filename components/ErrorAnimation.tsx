import React from 'react';

import ErrorIcon from '../assets/images/SVG/ErrorIcon.svg';
import PaymentStatusAnimation from './PaymentStatusAnimation';

const errorAnimation = require('../assets/images/Lottie/payment-error.json');

interface ErrorAnimationProps {
    size?: number;
}

function ErrorAnimation({ size }: ErrorAnimationProps) {
    return (
        <PaymentStatusAnimation
            source={errorAnimation}
            FallbackIcon={ErrorIcon}
            loop={false}
            size={size}
        />
    );
}

export default ErrorAnimation;
