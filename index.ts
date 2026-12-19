// Android Auto bridge first: when the car starts the app without UI, it must be listening
// before anything else. It's a no-op on iOS.
import './src/auto/bridge';
import 'expo-router/entry';
