#!/usr/bin/env python3
"""Turn OpenCV's SFace model (ONNX, Apache-2.0) into the file that Keepframe uses.

The network is the same. Its weights are stored as whole numbers from -127 to 127 with a
scale per channel, which makes the file a quarter of the size.

  pip install tensorflow-cpu==2.18.* onnx==1.17.0 "numpy<2.1"
  python scripts/convert-sface.py face_recognition_sface_2021dec.onnx src/model/face_identity.tflite
"""
import sys

import numpy as np
import onnx
import tensorflow as tf
from onnx import numpy_helper

model = onnx.load(sys.argv[1]).graph
known = {w.name: numpy_helper.to_array(w) for w in model.initializer}
x = start = tf.keras.Input((112, 112, 3), batch_size=1)
for node in model.node:
    w = [known.get(name) for name in node.input]
    attr = {a.name: onnx.helper.get_attribute_value(a) for a in node.attribute}
    if node.op_type == "Sub":
        x = x - float(w[1].item())
    elif node.op_type == "Mul":
        x = x * float(w[1].item())
    elif node.op_type == "Conv":
        pads, groups = attr.get("pads", [0] * 4), attr.get("group", 1)
        if any(pads):
            x = tf.keras.layers.ZeroPadding2D(((pads[0], pads[2]), (pads[1], pads[3])))(x)
        weights = [w[1].transpose(2, 3, 1, 0) if groups == 1 else w[1].transpose(2, 3, 0, 1)] + w[2:3]
        args = dict(strides=attr["strides"], use_bias=len(w) > 2)
        assert groups in (1, x.shape[-1]) and set(attr.get("dilations", [1])) == {1}
        layer = (tf.keras.layers.Conv2D(w[1].shape[0], w[1].shape[2:], **args) if groups == 1
                 else tf.keras.layers.DepthwiseConv2D(w[1].shape[2:], **args))
        x = layer(x)
        layer.set_weights(weights)
    elif node.op_type == "BatchNormalization":
        layer = tf.keras.layers.BatchNormalization(epsilon=attr.get("epsilon", 1e-5))
        x = layer(x, training=False)
        layer.set_weights([v.reshape(-1) for v in w[1:5]])
    elif node.op_type == "PRelu":
        layer = tf.keras.layers.PReLU(shared_axes=[1, 2])
        x = layer(x)
        layer.set_weights([w[1].reshape(1, 1, -1)])
    elif node.op_type == "Flatten":
        x = tf.keras.layers.Flatten()(tf.keras.layers.Permute((3, 1, 2))(x))
    elif node.op_type == "Gemm":
        assert attr.get("transB") == 1 and attr.get("alpha", 1) == attr.get("beta", 1) == 1
        layer = tf.keras.layers.Dense(w[1].shape[0])
        x = layer(x)
        layer.set_weights([w[1].T, w[2]])
    else:
        assert node.op_type == "Dropout", node.op_type

net = tf.keras.Model(start, x)
converter = tf.lite.TFLiteConverter.from_keras_model(net)
if "--full" not in sys.argv:
    converter.optimizations = [tf.lite.Optimize.DEFAULT]
with open(sys.argv[2], "wb") as out:
    out.write(converter.convert())
