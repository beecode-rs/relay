import { AndroidConfig, type ConfigPlugin, withAndroidStyles } from 'expo/config-plugins';

// Android keeps a window out of the camera cutout unless the cutout sits
// inside a system bar, so a tall notch leaves a black band above the app and
// nothing can be drawn there. `shortEdges` lets the window extend into the
// cutout on the short edges of the screen in every orientation; the safe
// area insets still report the cutout, so only content that chooses to (the
// terminal in full screen) runs under it.
const withDisplayCutout: ConfigPlugin = (config) => {
  return withAndroidStyles(config, (mod) => {
    AndroidConfig.Styles.assignStylesValue(mod.modResults, {
      add: true,
      name: 'android:windowLayoutInDisplayCutoutMode',
      parent: AndroidConfig.Styles.getAppThemeGroup(),
      targetApi: '28',
      value: 'shortEdges',
    });

    return mod;
  });
};

export default withDisplayCutout;
