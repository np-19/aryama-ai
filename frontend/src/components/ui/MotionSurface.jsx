import { motion as Motion, useIsPresent } from 'framer-motion';

// Exit frames stay visible while pointer and keyboard access end immediately.
export const MotionSurface = ({ modal = false, ref, ...props }) => {
  const present = useIsPresent();

  return (
    <Motion.div
      {...props}
      ref={ref}
      inert={!present}
      data-motion-exiting={present ? undefined : ''}
      data-modal-open={modal && present ? 'true' : undefined}
    />
  );
};
