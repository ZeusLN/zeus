import React from 'react';

import PendingIcon from '../assets/images/SVG/PendingIcon.svg';
import PaymentStatusAnimation from './PaymentStatusAnimation';

const pendingAnimation = require('../assets/images/Lottie/payment-pending.json');

interface PendingAnimationProps {
    size?: number;
}

function PendingAnimation({ size }: PendingAnimationProps) {
    return (
        <PaymentStatusAnimation
            source={pendingAnimation}
            FallbackIcon={PendingIcon}
            loop={true}
            size={size}
        />
    );
}

export default PendingAnimation;
