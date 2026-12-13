module tb;
  reg s0, s1, d;
  wire [3:0] out;
  reg [3:0] expected;
  integer i, errors;

  std_DeMux1to4 dut (
    .S0(s0), .S1(s1), .D(d),
    .I0(out[0]), .I1(out[1]), .I2(out[2]), .I3(out[3])
  );

  initial begin
    errors = 0;
    for (i = 0; i < 8; i = i + 1) begin
      {s1, s0, d} = i[2:0];
      #1;
      expected = d ? (4'b0001 << {s1, s0}) : 4'b0000;
      if (out !== expected) begin
        errors = errors + 1;
        $display("FAIL: S0=%b S1=%b D=%b expected %b, got %b", s0, s1, d, expected, out);
      end
    end
    if (errors == 0) $display("PASS: all 8 cases");
    else $fatal(1, "%0d failures", errors);
    $finish;
  end
endmodule
