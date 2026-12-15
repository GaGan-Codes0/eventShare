import { requireOptionalNativeModule } from 'expo-modules-core';

export type Cameras = { front: boolean; rear: boolean };

const native = requireOptionalNativeModule<{ cameras(): Promise<Cameras> }>('CameraCheck');

/**
 * The cameras the system's photo screen can open. Ask before `launchCameraAsync`: on iPhone, iPad
 * and Mac, opening it with no camera closes the app. Android answers for itself (the launch fails
 * politely), so without the native module both are assumed to be there.
 */
export async function cameras(): Promise<Cameras> {
  return native ? native.cameras() : { front: true, rear: true };
}
