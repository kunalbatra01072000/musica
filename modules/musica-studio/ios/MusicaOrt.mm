#import "MusicaOrt.h"

#include <memory>
#include <vector>

#include "onnxruntime_cxx_api.h"

static NSError *OrtError(const char *message) {
  return [NSError errorWithDomain:@"MusicaOrt"
                             code:1
                         userInfo:@{NSLocalizedDescriptionKey : [NSString stringWithUTF8String:message ?: "ONNX Runtime error"]}];
}

@implementation MusicaOrt {
  std::unique_ptr<Ort::Env> _env;
  std::unique_ptr<Ort::Session> _session;
}

- (nullable instancetype)initWithModelPath:(NSString *)path threads:(int)threads error:(NSError **)error {
  if (!(self = [super init])) return nil;
  try {
    _env = std::make_unique<Ort::Env>(ORT_LOGGING_LEVEL_WARNING, "musica");
    Ort::SessionOptions options;
    // Graph optimisation constant-folds the fp16 weights into fp32 copies (peak ~4.6 GB instead
    // of ~0.9 GB), which gets the app killed, so run the graph as shipped.
    options.SetGraphOptimizationLevel(GraphOptimizationLevel::ORT_DISABLE_ALL);
    options.DisableCpuMemArena();
    options.DisableMemPattern();
    options.SetIntraOpNumThreads(threads);
    _session = std::make_unique<Ort::Session>(*_env, path.UTF8String, options);
  } catch (const Ort::Exception &e) {
    if (error) *error = OrtError(e.what());
    return nil;
  }
  return self;
}

- (NSInteger)runInput:(const float *)input
           inputCount:(NSInteger)inputCount
                shape:(NSArray<NSNumber *> *)shape
            inputName:(NSString *)inputName
           outputName:(NSString *)outputName
               output:(float *)output
          outputCount:(NSInteger)outputCount
                error:(NSError **)error {
  try {
    std::vector<int64_t> dims;
    for (NSNumber *n in shape) dims.push_back(n.longLongValue);
    Ort::MemoryInfo memory = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);
    Ort::Value tensor = Ort::Value::CreateTensor<float>(memory, const_cast<float *>(input), (size_t)inputCount,
                                                        dims.data(), dims.size());
    const char *inNames[] = {inputName.UTF8String};
    const char *outNames[] = {outputName.UTF8String};
    std::vector<Ort::Value> outputs = _session->Run(Ort::RunOptions{nullptr}, inNames, &tensor, 1, outNames, 1);
    if (outputs.empty() || !outputs[0].IsTensor()) {
      if (error) *error = OrtError("The model returned nothing");
      return -1;
    }
    size_t count = outputs[0].GetTensorTypeAndShapeInfo().GetElementCount();
    size_t n = std::min(count, (size_t)outputCount);
    memcpy(output, outputs[0].GetTensorData<float>(), n * sizeof(float));
    return (NSInteger)n;
  } catch (const Ort::Exception &e) {
    if (error) *error = OrtError(e.what());
    return -1;
  }
}

@end
