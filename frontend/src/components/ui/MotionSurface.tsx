import type { Ref } from 'react';
import { type HTMLMotionProps, motion as Motion, useIsPresent } from 'framer-motion';

export interface MotionSurfaceProps extends HTMLMotionProps<'div'> {
  modal?: boolean;
  ref?: Ref<HTMLDivElement>;
}

// Exit frames stay visible while pointer and keyboard access end immediately.
export const MotionSurface = ({ modal = false, ref, ...props }: MotionSurfaceProps) => {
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
