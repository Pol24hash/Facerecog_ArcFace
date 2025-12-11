import onnxruntime as ort
import numpy as np

model_path = "models/arcface.onnx"
session = ort.InferenceSession(model_path)

# Create a dummy input (1, 3, 112, 112)
dummy_input = np.random.rand(1, 3, 112, 112).astype("float32")
input_name = session.get_inputs()[0].name
output = session.run(None, {input_name: dummy_input})

print("Model loaded and ran successfully")
