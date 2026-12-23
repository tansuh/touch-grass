const { withAppBuildGradle } = require('expo/config-plugins');

/** Each text that Expo's template must contain exactly once, and what replaces it. */
const CHANGES = [
  [
    '\nandroid {\n',
    `
// The key is kept outside the project, so that it can never end up in Git.
def releaseKeyFolder = new File(System.getProperty('user.home'), '.touch-grass')
def releaseKey = new File(releaseKeyFolder, 'release.p12')
def releaseKeySettings = new File(releaseKeyFolder, 'signing.properties')
def hasReleaseKey = releaseKey.isFile() && releaseKeySettings.isFile()

gradle.taskGraph.whenReady { graph ->
    def signs = ['validateSigningRelease', 'packageRelease', 'signReleaseBundle']
    if (!hasReleaseKey && graph.allTasks.any { it.project == project && it.name in signs }) {
        throw new GradleException("There is no key to sign the app with in \${releaseKeyFolder}. See 'On your own Android phone' in README.md.")
    }
}

android {
`,
  ],
  [
    `            keyPassword 'android'
        }
`,
    `            keyPassword 'android'
        }
        release {
            if (hasReleaseKey) {
                def keySettings = new Properties()
                releaseKeySettings.withInputStream { keySettings.load(it) }
                storeFile releaseKey
                storeType 'PKCS12'
                storePassword keySettings.getProperty('storePassword')
                keyAlias 'touch-grass'
                keyPassword keySettings.getProperty('storePassword')
            }
        }
`,
  ],
  [
    `            // Caution! In production, you need to generate your own keystore file.
            // see https://reactnative.dev/docs/signed-apk-android.
            signingConfig signingConfigs.debug
`,
    `            signingConfig signingConfigs.release
`,
  ],
];

/** Makes release builds use the user's own key. Debug builds keep the debug key. */
function addReleaseSigning(buildGradle) {
  if (CHANGES.every(([, after]) => buildGradle.includes(after))) return buildGradle;
  return CHANGES.reduce((text, [before, after]) => {
    const parts = text.split(before);
    if (parts.length !== 2) {
      throw new Error(
        `with-release-signing: expected this once in android/app/build.gradle, but found it ${parts.length - 1} times:\n${before}\n` +
          'Delete the android folder and try again. If that does not help, Expo changed its template, so update the plugin.',
      );
    }
    return parts.join(after);
  }, buildGradle);
}

module.exports = (config) =>
  withAppBuildGradle(config, (gradleConfig) => {
    gradleConfig.modResults.contents = addReleaseSigning(gradleConfig.modResults.contents);
    return gradleConfig;
  });
module.exports.addReleaseSigning = addReleaseSigning;
