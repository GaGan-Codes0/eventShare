import ExpoModulesCore
import UIKit

/// expo-image-picker sets `sourceType = .camera` without asking first, and UIKit raises an
/// exception (the app closes) when there's no camera. This is the question to ask before it.
public class CameraCheckModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CameraCheck")

    AsyncFunction("cameras") { () -> [String: Bool] in
      let any = UIImagePickerController.isSourceTypeAvailable(.camera)
      return [
        "front": any && UIImagePickerController.isCameraDeviceAvailable(.front),
        "rear": any && UIImagePickerController.isCameraDeviceAvailable(.rear),
      ]
    }.runOnQueue(.main)
  }
}
