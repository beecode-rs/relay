import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

// Follows the system "reduce motion" setting (on Android also "Animation
// off" in developer options); false until the first answer arrives.
export const useReducedMotion = (): boolean => {
  const [isReducedMotion, setIsReducedMotion] = useState(false);

  useEffect(() => {
    let isActive = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((isEnabled) => {
        if (isActive) {
          setIsReducedMotion(isEnabled);
        }
      })
      .catch(() => {
        return;
      });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (isEnabled) => {
      setIsReducedMotion(isEnabled);
    });

    return () => {
      isActive = false;
      subscription.remove();
    };
  }, []);

  return isReducedMotion;
};
