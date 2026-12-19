package expo.modules.musicaauto

import android.os.Bundle
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** JS side of the Android Auto bridge. See src/auto/bridge.ts. */
class MusicaAutoModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MusicaAuto")

    Events("onCommand", "onRequest")

    OnCreate {
      AutoBridge.attachModule(this@MusicaAutoModule, appContext.reactContext)
    }

    OnDestroy {
      AutoBridge.detachModule(this@MusicaAutoModule)
    }

    OnStartObserving {
      AutoBridge.setListening(true)
    }

    OnStopObserving {
      AutoBridge.setListening(false)
    }

    Function("setState") { json: String ->
      AutoBridge.setState(json)
    }

    Function("respond") { requestId: String, json: String ->
      AutoBridge.respond(requestId, json)
    }

    Function("notifyLibraryChanged") {
      AutoBridge.notifyLibraryChanged()
    }
  }

  fun emit(name: String, body: Bundle) = sendEvent(name, body)
}
