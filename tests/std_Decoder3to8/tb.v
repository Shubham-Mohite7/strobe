module tb;
  reg a, b, c;
  wire [7:0] y;
  reg [7:0] expected;
  integer i, errors;

  std_Decoder3to8 dut (
    .A(a), .B(b), .C(c),
    .Y0(y[0]), .Y1(y[1]), .Y2(y[2]), .Y3(y[3]),
    .Y4(y[4]), .Y5(y[5]), .Y6(y[6]), .Y7(y[7])
  );

  initial begin
    errors = 0;
    for (i = 0; i < 8; i = i + 1) begin
      {c, b, a} = i[2:0];
      #1;
      expected = 8'b00000001 << {c, b, a};
      if (y !== expected) begin
        errors = errors + 1;
        $display("FAIL: A=%b B=%b C=%b expected %b, got %b", a, b, c, expected, y);
      end
    end
    if (errors == 0) $display("PASS: all 8 cases");
    else $fatal(1, "%0d failures", errors);
    $finish;
  end
endmodule
