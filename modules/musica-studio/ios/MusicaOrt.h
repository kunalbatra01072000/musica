#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// Minimal ONNX Runtime session for the vocal model (C++ API underneath; see MusicaOrt.mm).
@interface MusicaOrt : NSObject

- (nullable instancetype)initWithModelPath:(NSString *)path threads:(int)threads error:(NSError **)error;

/// Runs the model on one float tensor and copies the named float output into `output`
/// (at most `outputCount` floats). Returns the number of floats copied, or -1 on error.
- (NSInteger)runInput:(const float *)input
           inputCount:(NSInteger)inputCount
                shape:(NSArray<NSNumber *> *)shape
            inputName:(NSString *)inputName
           outputName:(NSString *)outputName
               output:(float *)output
          outputCount:(NSInteger)outputCount
                error:(NSError **)error;

@end

NS_ASSUME_NONNULL_END
